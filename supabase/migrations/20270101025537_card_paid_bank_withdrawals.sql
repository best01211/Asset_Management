-- A transit card's fares leave the account once a month as one withdrawal, which only the bank app reports. It is a
-- check card payment, but could only be recorded as an expense paid from the account without a card.

-- As before (20261226102822_match_check_card_withdrawals.sql), and an expense can name the check card that paid it.
-- It is then recorded as a check card purchase joined to the withdrawal, like one the card app reported.
drop function public.resolve_bank_movement(uuid,integer,text,uuid,uuid);
create function public.resolve_bank_movement(
 p_id uuid,p_expected_version integer,p_action text,p_category_id uuid default null,p_other_account_id uuid default null,
 p_card_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 m public.bank_movements%rowtype;
 partner public.bank_movements%rowtype;
 source uuid;
 target uuid;
 at timestamptz;
 request uuid;
 result jsonb;
 draft uuid;
 txid uuid;
 waiting uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null or p_expected_version is null or p_action is null
  or p_action not in ('transfer','expense','income','card_payment','dismiss')
  or (p_card_id is not null and p_action<>'expense') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));
 select * into m from public.bank_movements where user_id=uid and id=p_id for update;
 if not found then raise exception 'BANK_MOVEMENT_NOT_FOUND' using errcode='P0002'; end if;
 -- A withdrawal joined to a purchase is decided with that purchase.
 if m.status<>'pending_review' or m.version<>p_expected_version or m.purchase_pending_id is not null then
  raise exception 'STALE_OR_NOT_REVIEWABLE' using errcode='P0001';
 end if;
 if m.pair_id is not null then
  select * into strict partner from public.bank_movements where user_id=uid and id=m.pair_id for update;
 end if;

 if p_action='card_payment' then
  if p_category_id is not null or p_other_account_id is null or m.direction<>'out' then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  perform 1 from public.financial_accounts a
  where a.user_id=uid and a.id=p_other_account_id and a.kind='liability' and a.active and a.currency='KRW';
  if not found then raise exception 'MOVEMENT_ACCOUNT_MISMATCH' using errcode='22023'; end if;
  if partner.id is not null then
   update public.bank_movements set pair_id=null,version=version+1,updated_at=now() where user_id=uid and id=partner.id;
   update public.bank_movements set pair_id=null where user_id=uid and id=m.id;
  end if;
  txid := private.record_card_payment_movement(uid,m.id,p_other_account_id);
  return jsonb_build_object('status','confirmed','resolution','card_payment','transaction_id',txid);
 end if;

 if p_action='transfer' then
  if p_category_id is not null or (partner.id is null)=(p_other_account_id is null) then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  if partner.id is not null then
   source := case m.direction when 'out' then m.account_id else partner.account_id end;
   target := case m.direction when 'out' then partner.account_id else m.account_id end;
   at := least(m.occurred_at,partner.occurred_at);
   request := case m.direction when 'out' then m.id else partner.id end;
  else
   source := case m.direction when 'out' then m.account_id else p_other_account_id end;
   target := case m.direction when 'out' then p_other_account_id else m.account_id end;
   at := m.occurred_at;
   request := m.id;
  end if;
  result := public.post_account_movement('own_transfer',m.amount_minor::text,least(at,statement_timestamp()),
   request,source,target,null);
 elsif p_action in ('expense','income') then
  if p_category_id is null or p_other_account_id is not null
   or m.direction<>(case p_action when 'expense' then 'out' else 'in' end) then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  if p_action='expense' then
   -- A withdrawal that came back to review after its purchase was corrected is recorded anew.
   request := case when exists (select 1 from public.pending_transactions p where p.user_id=uid and p.manual_request_id=m.id)
    then gen_random_uuid() else m.id end;
   result := public.create_manual_pending_expense(coalesce(m.counterparty,'계좌 출금'),m.amount_minor,m.occurred_at,
    case when p_card_id is null then 'cash' else 'debit_card' end,m.account_id,p_category_id,request,p_card_id);
   draft := (result->>'pending_transaction_id')::uuid;
   -- Joined first, so that confirming the purchase settles this withdrawal and not another one like it.
   if p_card_id is not null then
    if partner.id is not null then
     update public.bank_movements set pair_id=null,version=version+1,updated_at=now() where user_id=uid and id=partner.id;
     partner := null;
    end if;
    update public.bank_movements set pair_id=null,purchase_pending_id=draft where user_id=uid and id=m.id;
   end if;
   result := public.approve_pending_expense(draft,1,request);
  else
   result := public.record_income(jsonb_build_object('request_id',m.id,'category_id',p_category_id,
    'account_id',m.account_id,'amount_minor',m.amount_minor::text,
    'received_at',least(m.occurred_at,statement_timestamp()),'payer',coalesce(m.counterparty,''),'memo',''));
  end if;
 elsif p_category_id is not null or p_other_account_id is not null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 txid := (result->>'transaction_id')::uuid;

 -- Deciding one side of a pair as anything but a transfer leaves the other side to be decided on its own.
 if partner.id is not null and p_action<>'transfer' then
  update public.bank_movements set pair_id=null,version=version+1,updated_at=now() where user_id=uid and id=partner.id;
 end if;
 update public.bank_movements
 set status=case when p_action='dismiss' then 'dismissed' else 'confirmed' end,
     resolution=case when p_action='dismiss' then null else p_action end,
     transaction_id=txid,
     pair_id=case when p_action='transfer' then pair_id end,
     version=version+1,updated_at=now()
 where user_id=uid and (id=m.id or (p_action='transfer' and id=partner.id));

 -- A single movement recorded as a transfer: the other side, if it is already waiting, joins the same transfer.
 if p_action='transfer' and partner.id is null then
  select b.id into waiting from public.bank_movements b
  where b.user_id=uid and b.status='pending_review' and b.pair_id is null and b.purchase_pending_id is null
   and b.direction<>m.direction
   and b.account_id=p_other_account_id and b.amount_minor=m.amount_minor
   and b.occurred_at between m.occurred_at - interval '10 minutes' and m.occurred_at + interval '10 minutes'
  order by abs(extract(epoch from b.occurred_at - m.occurred_at)),b.created_at
  limit 1;
  if waiting is not null then perform private.attach_bank_movement(uid,waiting); end if;
 end if;
 return jsonb_build_object('status',case when p_action='dismiss' then 'dismissed' else 'confirmed' end,
  'resolution',nullif(p_action,'dismiss'),'transaction_id',txid);
end;
$$;
revoke all on function public.resolve_bank_movement(uuid,integer,text,uuid,uuid,uuid) from public,anon;
grant execute on function public.resolve_bank_movement(uuid,integer,text,uuid,uuid,uuid) to authenticated;

-- As before (20261207063050_payment_cards.sql), and an expense already recorded without a card can be given one. The
-- ledger entries stay as they are: the money left the same account either way.
create or replace function public.set_transaction_card(p_transaction_id uuid,p_card_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); tx record;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_transaction_id is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select t.kind,e.account_id into tx from public.transactions t
 join public.ledger_entries e on e.user_id=t.user_id and e.transaction_id=t.id and e.side='credit'
 where t.user_id=uid and t.id=p_transaction_id and t.kind in ('purchase_credit','purchase_debit','purchase_cash');
 if not found then raise exception 'CARD_PURCHASE_NOT_FOUND' using errcode='P0002'; end if;
 if p_card_id is null then
  if tx.kind='purchase_credit' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  delete from public.transaction_cards where user_id=uid and transaction_id=p_transaction_id;
  return;
 end if;
 if not private.card_fits(uid,p_card_id,tx.account_id,case tx.kind when 'purchase_credit' then 'credit_card' else 'debit_card' end) then
  raise exception 'CARD_ACCOUNT_MISMATCH' using errcode='22023';
 end if;
 insert into public.transaction_cards(user_id,transaction_id,card_id) values(uid,p_transaction_id,p_card_id)
 on conflict(user_id,transaction_id) do update set card_id=excluded.card_id,updated_at=now();
end;
$$;

-- As before (20261230040454_card_benefit_conditions.sql), and counts those expenses for the card they were given.
create or replace function private.card_benefit_workspace(p_month date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid(); from_day date; until_day date;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_month is null or p_month not between date '1901-01-01' and date '9998-11-01' or extract(day from p_month)<>1
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 from_day:=(p_month-interval '13 months')::date;
 until_day:=(p_month+interval '1 month')::date;
 return jsonb_build_object(
  'cards',(select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'kind',a.kind) order by a.kind desc,a.name,a.id),'[]')
   from public.payment_cards a where a.user_id=uid and a.active),
  'categories',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by g.sort_order,c.sort_order,c.name),'[]')
   from public.categories c join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id
   where c.user_id=uid and c.transaction_type='expense' and c.is_active),
  'terms',(select coalesce(jsonb_agg(jsonb_build_object('card_id',t.card_id,'version',t.version,'effective_from',t.effective_from,
    'effective_until',t.effective_until,'source',t.source,'annual_fee',t.annual_fee_minor::text,'fee_month',t.fee_month,'notes',t.notes,
    'excluded',to_jsonb(t.excluded_category_ids),'tiers',t.tiers,'rules',t.rules,'created_at',t.created_at)
    order by t.card_id,t.version),'[]') from public.card_benefit_terms t where t.user_id=uid),
  'lines',(with all_tx as (
    select t.id,t.kind,t.merchant,t.amount_minor,(t.occurred_at at time zone 'Asia/Seoul')::date as day,
     coalesce(k.card_id,(select o.card_id from public.account_movements m
      join public.transaction_cards o on o.user_id=m.user_id and o.transaction_id=m.original_purchase_id
      where m.user_id=uid and m.transaction_id=t.id and t.kind='purchase_refund' limit 1)) as card_id
    from public.transactions t left join public.transaction_cards k on k.user_id=t.user_id and k.transaction_id=t.id
    where t.user_id=uid and t.currency='KRW' and t.kind in ('purchase_credit','purchase_debit','purchase_cash','purchase_refund')
     and t.occurred_at>=from_day::timestamp at time zone 'Asia/Seoul' and t.occurred_at<until_day::timestamp at time zone 'Asia/Seoul'
     and not exists(select from public.purchase_reversals r where r.user_id=t.user_id and r.original_purchase_id=t.id)
   ), card_tx as (select * from all_tx where card_id is not null
   ), rows as (
    select x.id as tx,x.card_id,x.day,x.merchant,c.category_id,c.amount_minor as amount,null::uuid as original
    from card_tx x join public.reporting_purchase_categories c on c.user_id=uid and c.transaction_id=x.id where x.kind in ('purchase_credit','purchase_debit','purchase_cash')
    union all
    select x.id,x.card_id,x.day,x.merchant,c.category_id,-c.amount_minor,m.original_purchase_id
    from card_tx x join public.account_movements m on m.user_id=uid and m.transaction_id=x.id
    join public.reporting_refund_categories c on c.user_id=uid and c.transaction_id=x.id where x.kind='purchase_refund'
    union all
    select x.id,x.card_id,x.day,x.merchant,
     (select c.category_id from public.reporting_purchase_categories c where c.user_id=uid and c.transaction_id=m.original_purchase_id
      order by c.amount_minor desc,c.category_id limit 1),-x.amount_minor,m.original_purchase_id
    from card_tx x join public.account_movements m on m.user_id=uid and m.transaction_id=x.id
    where x.kind='purchase_refund' and not exists(select from public.refund_allocations r where r.user_id=uid and r.transaction_id=x.id)
   ) select coalesce(jsonb_agg(jsonb_build_object('tx',tx,'card_id',card_id,'date',day,'merchant',merchant,'category_id',category_id,
     'amount',amount::text,'original',original,
     'installment',exists(select from public.card_installment_plans i where i.user_id=uid and i.purchase_id=coalesce(original,tx)
      and i.first_month is not null),
     'overseas',exists(select from public.card_overseas_purchases o where o.user_id=uid and o.transaction_id=coalesce(original,tx)))
     order by day,tx),'[]') from rows),
  'spending',(select coalesce(jsonb_agg(jsonb_build_object('month',m,'category_id',category_id,'amount',amount::text) order by m,category_id),'[]')
   from (select to_char((d->>'day')::date,'YYYY-MM') as m,(d->>'category_id')::uuid as category_id,sum((d->>'amount_minor')::bigint) as amount
    from jsonb_array_elements(private.budget_daily_spending((p_month-interval '3 months')::date,until_day)) d
    where d->>'category_id' is not null group by 1,2) s),
  'statements',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'card_id',s.card_id,'month',to_char(s.statement_month,'YYYY-MM'),
    'start',s.period_start,'end',s.period_end,'benefit',s.benefit_minor::text) order by s.statement_month desc),'[]')
   from public.card_statements s where s.user_id=uid and s.stage='confirmed'
    and s.statement_month between (p_month-interval '12 months')::date and (p_month+interval '1 month')::date),
  'overrides',(select coalesce(jsonb_agg(jsonb_build_object('card_id',o.card_id,'month',to_char(o.month,'YYYY-MM'),
    'amount',o.amount_minor::text,'source',o.source) order by o.month),'[]')
   from public.card_benefit_performance o where o.user_id=uid and o.month between from_day and p_month),
  'ledger_start',(select min((t.occurred_at at time zone 'Asia/Seoul')::date) from public.transactions t where t.user_id=uid));
end;
$$;
