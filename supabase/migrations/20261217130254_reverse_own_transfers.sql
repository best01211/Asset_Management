-- A confirmed transfer between the user's own accounts can be corrected, the way a purchase is: the original stays,
-- and a correction on the same date moves the same amount back. A transfer is corrected once, with a reason.
-- Bank movements that recorded it go back to review, or join another transfer they belong to.
-- A deposit or withdrawal that arrives after its other side was already recorded as a transfer joins that transfer
-- instead of waiting to be recorded again.

alter table public.transactions drop constraint transactions_source_matches_kind,
 add constraint transactions_source_matches_kind check (
  (kind in ('opening_balance','card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment','purchase_reversal',
   'loan_repayment','loan_interest','income','income_reversal','transfer_reversal') and source_pending_id is null)
  or (kind in ('purchase_credit','purchase_debit','purchase_cash') and source_pending_id is not null));

-- Bank movements change only through their functions; the owner reads their own rows.
revoke all on public.bank_movements from public,anon,authenticated;
grant select on public.bank_movements to authenticated;

create table public.transfer_reversals (
 user_id uuid not null,
 original_transfer_id uuid not null,
 transaction_id uuid not null,
 reason text not null check (length(reason) between 1 and 200),
 primary key(user_id,original_transfer_id),
 unique(user_id,transaction_id),
 check(original_transfer_id<>transaction_id),
 constraint transfer_reversals_user_id_original_transfer_id_fkey
  foreign key(user_id,original_transfer_id) references public.transactions(user_id,id),
 constraint transfer_reversals_user_id_transaction_id_fkey
  foreign key(user_id,transaction_id) references public.transactions(user_id,id)
);
alter table public.transfer_reversals enable row level security;
revoke all on public.transfer_reversals from public,anon,authenticated;
grant select on public.transfer_reversals to authenticated;
create policy transfer_reversals_owner on public.transfer_reversals for select to authenticated
 using (user_id=(select auth.uid()));
create trigger transfer_reversal_immutable before update or delete on public.transfer_reversals
 for each row execute function public.prevent_purchase_reversal_change();
create trigger transfer_reversal_no_truncate before truncate on public.transfer_reversals
 for each statement execute function public.prevent_purchase_reversal_change();

create or replace function public.require_open_ledger_posting() returns trigger
language plpgsql set search_path = '' as $$
declare posting_kind text; draft_status text;
begin
 select kind into posting_kind from public.transactions where user_id=new.user_id and id=new.transaction_id;
 if posting_kind in ('opening_balance','card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment','purchase_reversal',
  'loan_repayment','loan_interest','income','income_reversal','transfer_reversal') then
  if tg_table_name='ledger_entries' then
   perform 1 from public.transactions where user_id=new.user_id and id=new.transaction_id for no key update;
   if not exists (select 1 from public.account_opening_balances where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.account_movements where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.purchase_reversals where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.income_records where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.income_reversals where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.transfer_reversals where user_id=new.user_id and transaction_id=new.transaction_id)
    then return new; end if;
  end if;
  raise exception 'CONFIRMED_LEDGER_IMMUTABLE' using errcode='55000';
 end if;

 select p.status into draft_status from public.transactions t join public.pending_transactions p
 on p.user_id=t.user_id and p.id=t.source_pending_id
 where t.user_id=new.user_id and t.id=new.transaction_id for share of p;
 if draft_status is distinct from 'pending_review' then
  raise exception 'CONFIRMED_LEDGER_IMMUTABLE' using errcode='55000';
 end if;
 return new;
end;
$$;
-- Transfer corrections must mirror the transfer they correct.
create or replace function public.assert_balanced_ledger() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
 txid uuid;
 tx record;
 opening record;
 original_id uuid;
 debit_id uuid;
 credit_id uuid;
 deb numeric;
 cred numeric;
 valid_currency boolean;
 line_count integer;
begin
 if tg_table_name='transactions' then txid := new.id; else txid := new.transaction_id; end if;
 select t.kind,t.currency,t.amount_minor,t.occurred_at,p.status,p.confirmed_transaction_id,p.payment_account_id into tx
 from public.transactions t left join public.pending_transactions p on p.user_id=t.user_id and p.id=t.source_pending_id
 where t.user_id=new.user_id and t.id=txid;
 select sum(e.amount_minor) filter(where e.side='debit'),sum(e.amount_minor) filter(where e.side='credit'),
  bool_and(e.currency=tx.currency and a.currency=tx.currency),count(*)
 into deb,cred,valid_currency,line_count
 from public.ledger_entries e join public.financial_accounts a on a.user_id=e.user_id and a.id=e.account_id
 where e.user_id=new.user_id and e.transaction_id=txid;
 if deb is distinct from tx.amount_minor or cred is distinct from tx.amount_minor or valid_currency is not true then
  raise exception 'LEDGER_UNBALANCED' using errcode='23514';
 end if;

 if tx.kind='purchase_reversal' then
  select p.id into original_id from public.purchase_reversals r join public.transactions p
   on p.user_id=r.user_id and p.id=r.original_purchase_id
   where r.user_id=new.user_id and r.transaction_id=txid
    and p.kind in ('purchase_credit','purchase_debit','purchase_cash')
    and p.occurred_at=tx.occurred_at and p.amount_minor=tx.amount_minor and p.currency=tx.currency
    and not exists (select 1 from public.account_movements m
     where m.user_id=r.user_id and m.original_purchase_id=p.id);
  if not found or line_count<>(select count(*) from public.ledger_entries e where e.user_id=new.user_id and e.transaction_id=original_id)
   or exists (
    select e.account_id,e.side,e.amount_minor from public.ledger_entries e where e.user_id=new.user_id and e.transaction_id=txid
    except all
    select e.account_id,case e.side when 'debit' then 'credit' else 'debit' end,e.amount_minor
    from public.ledger_entries e where e.user_id=new.user_id and e.transaction_id=original_id
   ) then
   raise exception 'LEDGER_UNBALANCED' using errcode='23514';
  end if;
  return null;
 elsif tx.kind='opening_balance' then
  select b.account_id,b.equity_account_id,b.amount_minor,b.effective_at,a.kind into opening
  from public.account_opening_balances b
  join public.financial_accounts a on a.user_id=b.user_id and a.id=b.account_id
  join public.financial_accounts eq on eq.user_id=b.user_id and eq.id=b.equity_account_id and eq.kind='equity'
  where b.user_id=new.user_id and b.transaction_id=txid;
  if not found or opening.kind not in ('asset','liability')
   or tx.currency<>'KRW' or opening.amount_minor<>tx.amount_minor or opening.effective_at<>tx.occurred_at then
   raise exception 'LEDGER_UNBALANCED' using errcode='23514';
  end if;
  debit_id := case opening.kind when 'asset' then opening.account_id else opening.equity_account_id end;
  credit_id := case opening.kind when 'asset' then opening.equity_account_id else opening.account_id end;
 elsif tx.kind in ('loan_repayment','loan_interest') then
  select m.debit_account_id,m.credit_account_id into debit_id,credit_id
  from public.account_movements m
  join public.financial_accounts d on d.user_id=m.user_id and d.id=m.debit_account_id
  join public.financial_accounts c on c.user_id=m.user_id and c.id=m.credit_account_id
  join public.loan_payments lp on lp.user_id=m.user_id and (lp.principal_transaction_id=txid or lp.interest_transaction_id=txid)
  join public.loans l on l.user_id=lp.user_id and l.id=lp.loan_id
  where m.user_id=new.user_id and m.transaction_id=txid and tx.currency='KRW' and m.original_purchase_id is null
   and lp.paid_at=tx.occurred_at and c.id=lp.from_account_id and c.kind='asset' and (
   (tx.kind='loan_repayment' and lp.principal_transaction_id=txid and lp.principal_minor=tx.amount_minor
    and d.id=l.account_id and d.kind='liability')
   or (tx.kind='loan_interest' and lp.interest_transaction_id=txid and lp.interest_minor=tx.amount_minor and d.kind='expense'
    and exists (select 1 from public.categories cat where cat.user_id=lp.user_id and cat.id=lp.interest_category_id
     and cat.expense_account_id=d.id)));
  if not found then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
 elsif tx.kind='income' then
  select m.debit_account_id,m.credit_account_id into debit_id,credit_id
  from public.account_movements m
  join public.income_records r on r.user_id=m.user_id and r.transaction_id=txid
  join public.financial_accounts d on d.user_id=m.user_id and d.id=m.debit_account_id
  join public.financial_accounts c on c.user_id=m.user_id and c.id=m.credit_account_id
  where m.user_id=new.user_id and m.transaction_id=txid and tx.currency='KRW' and m.original_purchase_id is null
   and r.amount_minor=tx.amount_minor and r.received_at=tx.occurred_at
   and d.id=r.account_id and d.kind='asset' and c.id=r.income_account_id and c.kind='income';
  if not found then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
 elsif tx.kind='income_reversal' then
  select m.debit_account_id,m.credit_account_id into debit_id,credit_id
  from public.account_movements m
  join public.income_reversals v on v.user_id=m.user_id and v.transaction_id=txid
  join public.income_records r on r.user_id=v.user_id and r.id=v.income_id
  where m.user_id=new.user_id and m.transaction_id=txid and tx.currency='KRW' and m.original_purchase_id is null
   and r.amount_minor=tx.amount_minor and r.received_at=tx.occurred_at
   and m.debit_account_id=r.income_account_id and m.credit_account_id=r.account_id;
  if not found then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
 elsif tx.kind='transfer_reversal' then
  -- A transfer correction moves the same amount back between the original transfer's two accounts, on its date.
  select m.debit_account_id,m.credit_account_id into debit_id,credit_id
  from public.account_movements m
  join public.transfer_reversals v on v.user_id=m.user_id and v.transaction_id=txid
  join public.transactions o on o.user_id=v.user_id and o.id=v.original_transfer_id and o.kind='own_transfer'
  join public.account_movements om on om.user_id=o.user_id and om.transaction_id=o.id
  where m.user_id=new.user_id and m.transaction_id=txid and tx.currency='KRW' and m.original_purchase_id is null
   and o.amount_minor=tx.amount_minor and o.occurred_at=tx.occurred_at and o.currency=tx.currency
   and m.debit_account_id=om.credit_account_id and m.credit_account_id=om.debit_account_id;
  if not found then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
 elsif tx.kind in ('card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment') then
  select m.debit_account_id,m.credit_account_id into debit_id,credit_id
  from public.account_movements m
  join public.financial_accounts d on d.user_id=m.user_id and d.id=m.debit_account_id
  join public.financial_accounts c on c.user_id=m.user_id and c.id=m.credit_account_id
  where m.user_id=new.user_id and m.transaction_id=txid and tx.currency='KRW' and (
   (tx.kind='card_payment' and d.kind='liability' and c.kind='asset' and m.original_purchase_id is null)
   or (tx.kind='own_transfer' and d.kind='asset' and c.kind='asset' and m.original_purchase_id is null)
   or (tx.kind='transfer_fee' and d.kind='expense' and c.kind='asset' and m.original_purchase_id is null
    and exists (
     select 1 from public.transfer_fees f
     join public.account_movements transfer on transfer.user_id=f.user_id and transfer.transaction_id=f.transfer_id
     join public.transactions original on original.user_id=transfer.user_id and original.id=transfer.transaction_id
     join public.categories category on category.user_id=f.user_id and category.id=f.category_id
     where f.user_id=m.user_id and f.transaction_id=m.transaction_id
      and original.kind='own_transfer' and original.occurred_at=tx.occurred_at
      and transfer.credit_account_id=c.id and category.expense_account_id=d.id))
   or (tx.kind='balance_adjustment' and m.original_purchase_id is null
    and exists (
     select 1 from public.balance_adjustments adjustment
     join public.account_balance_checks check_row on check_row.user_id=adjustment.user_id and check_row.id=adjustment.balance_check_id
     where adjustment.user_id=m.user_id and adjustment.transaction_id=m.transaction_id
      and check_row.observed_at=tx.occurred_at
      and abs(check_row.actual_minor-check_row.ledger_minor)=tx.amount_minor
      and (d.id=check_row.account_id and c.kind='equity'
       and ((d.kind='asset' and check_row.actual_minor>check_row.ledger_minor)
        or (d.kind='liability' and check_row.actual_minor<check_row.ledger_minor))
       or c.id=check_row.account_id and d.kind='equity'
       and ((c.kind='liability' and check_row.actual_minor>check_row.ledger_minor)
        or (c.kind='asset' and check_row.actual_minor<check_row.ledger_minor)))))
   or (tx.kind='purchase_refund' and d.kind in ('asset','liability') and c.kind='expense'
    and exists (select 1 from public.transactions p
     join public.ledger_entries payout on payout.user_id=p.user_id and payout.transaction_id=p.id
      and payout.side='credit' and payout.account_id=d.id
     join public.ledger_entries spend on spend.user_id=p.user_id and spend.transaction_id=p.id
      and spend.side='debit' and spend.account_id=c.id
     where p.user_id=m.user_id and p.id=m.original_purchase_id and p.currency='KRW'
      and p.kind in ('purchase_credit','purchase_debit','purchase_cash') and p.occurred_at<=tx.occurred_at))
  );
  if not found then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
  if tx.kind='purchase_refund' then
   if not public.posted_category_entries_match(new.user_id,txid,'credit')
    or not exists (select 1 from public.ledger_entries e where e.user_id=new.user_id and e.transaction_id=txid
     and e.side='debit' and e.account_id=debit_id and e.amount_minor=tx.amount_minor)
    or exists (
     select 1 from public.refund_allocations r join public.account_movements m
      on m.user_id=r.user_id and m.transaction_id=r.transaction_id
     where r.user_id=new.user_id and r.transaction_id=txid and not exists (
      select 1 from public.transaction_splits s join public.categories c on c.user_id=s.user_id and c.id=s.category_id
      where s.user_id=r.user_id and s.transaction_id=m.original_purchase_id and s.category_id=r.category_id
       and coalesce(s.expense_account_id,c.expense_account_id)=r.expense_account_id and s.amount_minor>=r.amount_minor
     )
    ) then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
   return null;
  end if;
 else
  if tx.status is distinct from 'confirmed' or tx.confirmed_transaction_id is distinct from txid
   or not public.posted_category_entries_match(new.user_id,txid,'debit')
   or not exists (select 1 from public.ledger_entries e where e.user_id=new.user_id and e.transaction_id=txid
    and e.side='credit' and e.account_id=tx.payment_account_id and e.amount_minor=tx.amount_minor) then
   raise exception 'LEDGER_UNBALANCED' using errcode='23514';
  end if;
  return null;
 end if;

 if line_count<>2
  or not exists (select 1 from public.ledger_entries where user_id=new.user_id and transaction_id=txid and side='debit' and account_id=debit_id)
  or not exists (select 1 from public.ledger_entries where user_id=new.user_id and transaction_id=txid and side='credit' and account_id=credit_id)
  then raise exception 'LEDGER_UNBALANCED' using errcode='23514'; end if;
 return null;
end;
$$;

-- Joins a bank movement waiting for review to the transfer it is the other side of: a transfer of the same amount
-- within ten minutes that already moved money into (for a deposit) or out of (for a withdrawal) the movement's
-- account, is not corrected, and has no movement of this direction yet. Returns the transfer, or null.
create function private.attach_bank_movement(p_user uuid,p_movement uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
 m public.bank_movements%rowtype;
 transfer uuid;
 partner uuid;
begin
 select * into m from public.bank_movements
 where user_id=p_user and id=p_movement and status='pending_review' and pair_id is null for update;
 if not found then return null; end if;
 select t.id into transfer from public.transactions t
 join public.account_movements am on am.user_id=t.user_id and am.transaction_id=t.id
 where t.user_id=p_user and t.kind='own_transfer' and t.currency='KRW' and t.amount_minor=m.amount_minor
  and t.occurred_at between m.occurred_at - interval '10 minutes' and m.occurred_at + interval '10 minutes'
  and (case m.direction when 'in' then am.debit_account_id else am.credit_account_id end)=m.account_id
  and not exists (select 1 from public.transfer_reversals r where r.user_id=p_user and r.original_transfer_id=t.id)
  and not exists (select 1 from public.bank_movements b
   where b.user_id=p_user and b.transaction_id=t.id and b.direction=m.direction)
 order by abs(extract(epoch from t.occurred_at - m.occurred_at)),t.id
 limit 1;
 if transfer is null then return null; end if;
 select b.id into partner from public.bank_movements b
 where b.user_id=p_user and b.transaction_id=transfer and b.direction<>m.direction and b.pair_id is null
 limit 1;
 update public.bank_movements set status='confirmed',resolution='transfer',transaction_id=transfer,pair_id=partner,
  version=version+1,updated_at=now()
 where user_id=p_user and id=m.id;
 if partner is not null then
  update public.bank_movements set pair_id=m.id,version=version+1,updated_at=now() where user_id=p_user and id=partner;
 end if;
 return transfer;
end;
$$;
revoke all on function private.attach_bank_movement(uuid,uuid) from public,anon,authenticated;

create or replace function public.ingest_bank_movement(
 p_device_event_id text,p_source_package text,p_received_at timestamptz,p_account_id uuid,
 p_direction text,p_amount_minor bigint,p_occurred_at timestamptz,p_counterparty text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 event_row public.notification_events%rowtype;
 movement public.bank_movements%rowtype;
 party text := nullif(left(trim(p_counterparty),100),'');
 partner uuid;
 transfer uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if coalesce(length(p_device_event_id),0) not between 1 and 200 or trim(p_device_event_id)=''
  or p_source_package is null or length(p_source_package)>200
  or p_source_package !~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
  or p_received_at is null or not isfinite(p_received_at)
  or p_account_id is null or p_direction is null or p_direction not in ('in','out')
  or p_amount_minor is null or p_amount_minor not between 1 and 9007199254740991
  or p_occurred_at is null or not isfinite(p_occurred_at) then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform 1 from public.financial_accounts a
 where a.user_id=uid and a.id=p_account_id and a.kind='asset' and a.currency='KRW' and a.active;
 if not found then raise exception 'BANK_ACCOUNT_INVALID' using errcode='22023'; end if;

 -- Pairing reads the user's other movements, so their movements are taken one at a time.
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));

 -- The source package and first receipt time describe the same OS event on every retry.
 insert into public.notification_events(user_id,device_event_id,source_package,received_at)
 values(uid,p_device_event_id,p_source_package,p_received_at)
 on conflict (user_id,device_event_id) do nothing;
 select * into strict event_row from public.notification_events
 where user_id=uid and device_event_id=p_device_event_id for no key update;
 if event_row.source_package<>p_source_package or event_row.received_at<>p_received_at
  or exists (select 1 from public.pending_transactions p where p.user_id=uid and p.notification_event_id=event_row.id) then
  raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
 end if;

 select * into movement from public.bank_movements where user_id=uid and notification_event_id=event_row.id;
 if found then
  if movement.account_id<>p_account_id or movement.direction<>p_direction or movement.amount_minor<>p_amount_minor
   or movement.occurred_at<>p_occurred_at or movement.counterparty is distinct from party then
   raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
   'bank_movement_id',movement.id,'pair_id',movement.pair_id,'replayed',true,
   'attached_transaction_id',case when movement.status='confirmed' then movement.transaction_id end);
 end if;

 insert into public.bank_movements(user_id,notification_event_id,account_id,direction,amount_minor,occurred_at,counterparty)
 values(uid,event_row.id,p_account_id,p_direction,p_amount_minor,p_occurred_at,party)
 returning * into movement;
 update public.notification_events set parse_error_code=null where user_id=uid and id=event_row.id;

 -- The closest opposite movement of the same amount on another of the user's accounts.
 select m.id into partner from public.bank_movements m
 where m.user_id=uid and m.status='pending_review' and m.pair_id is null and m.id<>movement.id
  and m.direction<>p_direction and m.account_id<>p_account_id and m.amount_minor=p_amount_minor
  and m.occurred_at between p_occurred_at - interval '10 minutes' and p_occurred_at + interval '10 minutes'
 order by abs(extract(epoch from m.occurred_at - p_occurred_at)),m.created_at
 limit 1;
 if partner is not null then
  update public.bank_movements set pair_id=case when id=movement.id then partner else movement.id end,updated_at=now()
  where user_id=uid and id in (movement.id,partner);
 else
  -- The other side may already be recorded as a transfer: then this movement is part of it, not a new one.
  transfer := private.attach_bank_movement(uid,movement.id);
  if transfer is not null then
   select pair_id into partner from public.bank_movements where user_id=uid and id=movement.id;
  end if;
 end if;
 return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
  'bank_movement_id',movement.id,'pair_id',partner,'replayed',false,'attached_transaction_id',transfer);
end;
$$;

create or replace function public.resolve_bank_movement(
 p_id uuid,p_expected_version integer,p_action text,p_category_id uuid default null,p_other_account_id uuid default null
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
 txid uuid;
 waiting uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null or p_expected_version is null or p_action is null
  or p_action not in ('transfer','expense','income','dismiss') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));
 select * into m from public.bank_movements where user_id=uid and id=p_id for update;
 if not found then raise exception 'BANK_MOVEMENT_NOT_FOUND' using errcode='P0002'; end if;
 if m.status<>'pending_review' or m.version<>p_expected_version then
  raise exception 'STALE_OR_NOT_REVIEWABLE' using errcode='P0001';
 end if;
 if m.pair_id is not null then
  select * into strict partner from public.bank_movements where user_id=uid and id=m.pair_id for update;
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
   result := public.create_manual_pending_expense(coalesce(m.counterparty,'계좌 출금'),m.amount_minor,m.occurred_at,
    'cash',m.account_id,p_category_id,m.id,null);
   result := public.approve_pending_expense((result->>'pending_transaction_id')::uuid,1,m.id);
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
  where b.user_id=uid and b.status='pending_review' and b.pair_id is null and b.direction<>m.direction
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

-- Corrects a confirmed transfer between the user's own accounts. A transfer that carries a fee or a goal
-- contribution is corrected where those were recorded. A retry with the same reason returns the first correction.
create function public.reverse_own_transfer(p_transfer_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 original record;
 prior public.transfer_reversals%rowtype;
 reason_text text := btrim(p_reason);
 txid uuid;
 movement uuid;
 returned integer := 0;
 attached integer := 0;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_transfer_id is null or reason_text is null or length(reason_text) not between 1 and 200 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));
 select t.amount_minor,t.currency,t.occurred_at,m.debit_account_id,m.credit_account_id into original
 from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id
 where t.user_id=uid and t.id=p_transfer_id and t.kind='own_transfer' and t.currency='KRW'
 for update of t;
 if not found then raise exception 'ORIGINAL_TRANSFER_NOT_FOUND' using errcode='P0002'; end if;

 select * into prior from public.transfer_reversals r where r.user_id=uid and r.original_transfer_id=p_transfer_id;
 if found then
  if prior.reason<>reason_text then raise exception 'TRANSFER_ALREADY_REVERSED' using errcode='23505'; end if;
  return jsonb_build_object('transaction_id',prior.transaction_id,'replayed',true);
 end if;
 if exists (select 1 from public.transfer_fees f where f.user_id=uid and f.transfer_id=p_transfer_id) then
  raise exception 'TRANSFER_HAS_FEE' using errcode='23514';
 end if;
 if exists (select 1 from public.goal_contributions g where g.user_id=uid and g.transfer_id=p_transfer_id) then
  raise exception 'TRANSFER_LINKED_TO_GOAL' using errcode='23514';
 end if;

 insert into public.transactions(user_id,kind,amount_minor,currency,merchant,occurred_at)
 values(uid,'transfer_reversal',original.amount_minor,original.currency,'이체 기록 정정',original.occurred_at)
 returning id into txid;
 insert into public.ledger_entries(user_id,transaction_id,account_id,side,amount_minor,currency)
 values(uid,txid,original.credit_account_id,'debit',original.amount_minor,original.currency),
  (uid,txid,original.debit_account_id,'credit',original.amount_minor,original.currency);
 insert into public.account_movements(user_id,transaction_id,request_id,debit_account_id,credit_account_id)
 values(uid,txid,gen_random_uuid(),original.credit_account_id,original.debit_account_id);
 insert into public.transfer_reversals(user_id,original_transfer_id,transaction_id,reason)
 values(uid,p_transfer_id,txid,reason_text);
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'transaction',p_transfer_id,'transfer_reversal',
  jsonb_build_object('reversal_id',txid,'amount_minor',original.amount_minor::text,'reason',reason_text));

 -- Bank movements recorded as this transfer go back to review, a pair still paired. A single movement joins
 -- another transfer it belongs to, if there is one.
 for movement in
  update public.bank_movements set status='pending_review',resolution=null,transaction_id=null,
   version=version+1,updated_at=now()
  where user_id=uid and transaction_id=p_transfer_id returning id
 loop
  returned := returned+1;
  if private.attach_bank_movement(uid,movement) is not null then attached := attached+1; end if;
 end loop;
 return jsonb_build_object('transaction_id',txid,'replayed',false,
  'returned_movements',returned-attached,'attached_movements',attached);
end;
$$;
revoke all on function public.reverse_own_transfer(uuid,text) from public,anon;
grant execute on function public.reverse_own_transfer(uuid,text) to authenticated;
