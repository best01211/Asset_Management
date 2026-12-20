-- A balance a bank notification reported that differs from the ledger can be settled from the comparison itself.
-- The difference is recorded as one balance adjustment against an equity account, so it never counts as spending or
-- income and stays out of the month's available amount. Each user keeps one such account instead of one per
-- adjustment. The ledger stays as it is: an adjustment is undone the way a transfer is corrected, by a correction
-- that moves the same amount back, with a reason.
-- The comparison also tells when the difference first appeared: the earliest notification after the last one that
-- matched the ledger, so a missing transaction can be entered just before it.

-- The equity account balance adjustments post against, made on first use.
create function private.balance_adjustment_equity(p_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare equity_id uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended('balance_adjustment_equity:' || p_user::text,0));
 select id into equity_id from public.financial_accounts
 where user_id=p_user and kind='equity' and currency='KRW' and name='잔액 조정 상계'
 order by created_at,id limit 1;
 if not found then
  insert into public.financial_accounts(user_id,name,kind,currency)
  values(p_user,'잔액 조정 상계','equity','KRW') returning id into equity_id;
 end if;
 return equity_id;
end;
$$;
revoke all on function private.balance_adjustment_equity(uuid) from public,anon,authenticated;

-- A correction of a balance adjustment mirrors it, like a transfer correction.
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
  -- A transfer correction moves the same amount back between the original's two accounts, on its date. A balance
  -- adjustment is undone the same way.
  select m.debit_account_id,m.credit_account_id into debit_id,credit_id
  from public.account_movements m
  join public.transfer_reversals v on v.user_id=m.user_id and v.transaction_id=txid
  join public.transactions o on o.user_id=v.user_id and o.id=v.original_transfer_id and o.kind in ('own_transfer','card_payment','balance_adjustment')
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

-- Corrects a confirmed own transfer or card bill payment, and now also undoes a balance adjustment.
create or replace function public.reverse_own_transfer(p_transfer_id uuid,p_reason text) returns jsonb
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
 select t.kind,t.amount_minor,t.currency,t.occurred_at,m.debit_account_id,m.credit_account_id into original
 from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id
 where t.user_id=uid and t.id=p_transfer_id and t.kind in ('own_transfer','card_payment','balance_adjustment') and t.currency='KRW'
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
 if exists (select 1 from public.card_statement_payments s where s.user_id=uid and s.payment_id=p_transfer_id) then
  raise exception 'CARD_PAYMENT_ON_STATEMENT' using errcode='23514';
 end if;

 insert into public.transactions(user_id,kind,amount_minor,currency,merchant,occurred_at)
 values(uid,'transfer_reversal',original.amount_minor,original.currency,
  case original.kind when 'card_payment' then '카드 대금 기록 정정' when 'balance_adjustment' then '잔액 조정 되돌림'
   else '이체 기록 정정' end,original.occurred_at)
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

 -- Bank movements recorded as this transfer or payment go back to review, a pair still paired. A single movement
 -- joins another transfer it belongs to, if there is one.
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

-- Posts against the one equity account balance adjustments share.
create or replace function public.approve_balance_adjustment(p_balance_check_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 comparison public.account_balance_checks%rowtype;
 account_row public.financial_accounts%rowtype;
 calculated numeric;
 difference numeric;
 txid uuid;
 equity_id uuid;
 account_is_debit boolean;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 select * into comparison from public.account_balance_checks
 where user_id=uid and id=p_balance_check_id for update;
 if not found then raise exception 'BALANCE_CHECK_NOT_FOUND' using errcode='P0002'; end if;
 select transaction_id into txid from public.balance_adjustments where user_id=uid and balance_check_id=p_balance_check_id;
 if found then return jsonb_build_object('transaction_id',txid,'replayed',true); end if;

 select * into account_row from public.financial_accounts
 where user_id=uid and id=comparison.account_id for update;
 select balance into calculated from public.calculate_account_balance(comparison.account_id,comparison.observed_at);
 if calculated is distinct from comparison.ledger_minor or exists (
  select 1 from public.balance_adjustments adjustment
  join public.account_balance_checks prior on prior.user_id=adjustment.user_id and prior.id=adjustment.balance_check_id
  where prior.user_id=uid and prior.account_id=comparison.account_id and prior.observed_at>comparison.observed_at
 ) then
  raise exception 'BALANCE_CHECK_STALE' using errcode='P0001';
 end if;
 difference := comparison.actual_minor-calculated;
 if difference=0 then raise exception 'NO_BALANCE_DIFFERENCE' using errcode='22023'; end if;
 if abs(difference)>9223372036854775807 then raise exception 'ADJUSTMENT_AMOUNT_OUT_OF_RANGE' using errcode='22023'; end if;

 equity_id := private.balance_adjustment_equity(uid);
 account_is_debit := (account_row.kind='asset' and difference>0) or (account_row.kind='liability' and difference<0);
 txid := public.post_derived_account_entry(uid,'balance_adjustment',abs(difference)::bigint,comparison.observed_at,
  case when account_is_debit then comparison.account_id else equity_id end,
  case when account_is_debit then equity_id else comparison.account_id end,'잔액 차액 조정');
 insert into public.balance_adjustments(user_id,balance_check_id,transaction_id) values(uid,p_balance_check_id,txid);
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'transaction',txid,'balance_adjustment',jsonb_build_object(
  'balance_check_id',p_balance_check_id,'difference_minor',difference::text));
 return jsonb_build_object('transaction_id',txid,'replayed',false);
end;
$$;

-- For each account, the latest balance a bank notification reported, next to the ledger balance at that moment.
-- first_difference_at: while they differ, the earliest of the account's last 50 reported balances after the last one
-- that matched the ledger or could not be compared (before the opening balance).
drop function public.list_bank_balance_checks();
create function public.list_bank_balance_checks() returns table (
 account_id uuid,account_name text,account_kind text,bank_movement_id uuid,observed_at timestamptz,
 reported_minor text,ledger_minor text,difference_minor text,waiting_count integer,first_difference_at timestamptz)
language sql stable set search_path = '' as $$
 select a.id,a.name,a.kind,m.id,m.occurred_at,m.balance_minor::text,c.balance::text,(m.balance_minor-c.balance)::text,
  (select count(*)::integer from public.bank_movements w
   where w.user_id=m.user_id and w.account_id=m.account_id and w.status='pending_review'
    and w.occurred_at<date_trunc('minute',m.occurred_at)+interval '1 minute'),
  first.at
 from (
  select distinct on (b.account_id) b.* from public.bank_movements b
  where b.user_id=(select auth.uid()) and b.balance_minor is not null
  order by b.account_id,b.occurred_at desc,b.created_at desc
 ) m
 join public.financial_accounts a on a.user_id=m.user_id and a.id=m.account_id
 left join lateral public.calculate_account_balance(m.account_id,
  date_trunc('minute',m.occurred_at)+interval '1 minute'-interval '1 microsecond') c on true
 left join lateral (
  with recent as (
   select h.occurred_at,h.balance_minor-hc.balance as difference from (
    select b.occurred_at,b.balance_minor from public.bank_movements b
    where b.user_id=m.user_id and b.account_id=m.account_id and b.balance_minor is not null
    order by b.occurred_at desc,b.created_at desc limit 50
   ) h
   left join lateral public.calculate_account_balance(m.account_id,
    date_trunc('minute',h.occurred_at)+interval '1 minute'-interval '1 microsecond') hc on true
  )
  select min(r.occurred_at) as at from recent r
  where r.occurred_at>coalesce((select max(z.occurred_at) from recent z where z.difference is null or z.difference=0),
   '-infinity'::timestamptz)
 ) first on m.balance_minor<>c.balance
 order by a.name,a.id;
$$;
revoke all on function public.list_bank_balance_checks() from public,anon;
grant execute on function public.list_bank_balance_checks() to authenticated;

-- Records the difference between the balance a bank notification reported and the ledger at that minute as one
-- balance adjustment. It settles only the account's latest reported balance, with nothing left waiting for review up
-- to then, and only the difference the caller saw. A retry with the same request returns the first adjustment.
create function public.record_bank_balance_adjustment(
 p_bank_movement_id uuid,p_expected_difference_minor text,p_request_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 movement public.bank_movements%rowtype;
 check_row public.account_balance_checks%rowtype;
 observed timestamptz;
 calculated numeric;
 result jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_bank_movement_id is null or p_request_id is null or p_expected_difference_minor is null
  or p_expected_difference_minor !~ '^-?[1-9][0-9]{0,18}$' then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));
 select * into movement from public.bank_movements where user_id=uid and id=p_bank_movement_id and balance_minor is not null;
 if not found then raise exception 'BANK_MOVEMENT_NOT_FOUND' using errcode='P0002'; end if;

 select * into check_row from public.account_balance_checks where user_id=uid and request_id=p_request_id;
 if found then
  if check_row.account_id<>movement.account_id or check_row.actual_minor<>movement.balance_minor then
   raise exception 'BALANCE_CHECK_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return public.approve_balance_adjustment(check_row.id)
   || jsonb_build_object('difference_minor',(check_row.actual_minor-check_row.ledger_minor)::text);
 end if;

 if exists (select 1 from public.bank_movements b where b.user_id=uid and b.account_id=movement.account_id
   and b.balance_minor is not null and b.id<>movement.id
   and (b.occurred_at>movement.occurred_at or b.occurred_at=movement.occurred_at and b.created_at>movement.created_at)) then
  raise exception 'BALANCE_CHECK_STALE' using errcode='P0001';
 end if;
 observed := least(date_trunc('minute',movement.occurred_at)+interval '1 minute'-interval '1 microsecond',statement_timestamp());
 if exists (select 1 from public.bank_movements w where w.user_id=uid and w.account_id=movement.account_id
   and w.status='pending_review' and w.occurred_at<=observed) then
  raise exception 'BANK_MOVEMENTS_WAITING' using errcode='P0001';
 end if;
 select balance into calculated from public.calculate_account_balance(movement.account_id,observed);
 if calculated is null then raise exception 'OPENING_BALANCE_REQUIRED' using errcode='22023'; end if;
 if movement.balance_minor-calculated=0 then raise exception 'NO_BALANCE_DIFFERENCE' using errcode='22023'; end if;
 if (movement.balance_minor-calculated)::text<>p_expected_difference_minor then
  raise exception 'BALANCE_CHECK_STALE' using errcode='P0001';
 end if;

 insert into public.account_balance_checks(user_id,account_id,request_id,observed_at,actual_minor,ledger_minor)
 values(uid,movement.account_id,p_request_id,observed,movement.balance_minor,calculated) returning * into check_row;
 result := public.approve_balance_adjustment(check_row.id);
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'transaction',(result->>'transaction_id')::uuid,'bank_balance_adjustment',
  jsonb_build_object('bank_movement_id',movement.id,'balance_check_id',check_row.id));
 return result || jsonb_build_object('difference_minor',(movement.balance_minor-calculated)::text);
end;
$$;
revoke all on function public.record_bank_balance_adjustment(uuid,text,uuid) from public,anon;
grant execute on function public.record_bank_balance_adjustment(uuid,text,uuid) to authenticated;
