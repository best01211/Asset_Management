-- Q51~Q53, Q58: loans are KRW liability accounts with repayment terms.
-- A repayment posts principal (liability down, bank down) and interest (expense, bank down) as separate entries.
-- Loan accounts are kept inactive so they never appear as card or payment choices; balances still list them.

alter table public.transactions drop constraint transactions_source_matches_kind,
 add constraint transactions_source_matches_kind check (
  (kind in ('opening_balance','card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment','purchase_reversal',
   'loan_repayment','loan_interest') and source_pending_id is null)
  or (kind in ('purchase_credit','purchase_debit','purchase_cash') and source_pending_id is not null));

create table public.loans (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 account_id uuid not null,
 request_id uuid not null,
 name text not null check (length(trim(name)) between 1 and 100),
 lender text not null default '' check (length(lender)<=100),
 original_principal_minor bigint not null check (original_principal_minor>0),
 annual_rate numeric(7,4) not null check (annual_rate>=0 and annual_rate<=100),
 method text not null check (method in ('equal_payment','equal_principal','bullet')),
 start_date date not null check (start_date between date '1900-01-01' and date '9990-12-31'),
 term_months integer not null check (term_months between 1 and 600),
 payment_day integer not null check (payment_day between 1 and 31),
 repayment_account_id uuid not null,
 interest_category_id uuid not null,
 created_at timestamptz not null default now(),
 unique(user_id,id),
 unique(user_id,account_id),
 unique(user_id,request_id),
 foreign key(user_id,account_id) references public.financial_accounts(user_id,id),
 foreign key(user_id,repayment_account_id) references public.financial_accounts(user_id,id),
 foreign key(user_id,interest_category_id) references public.categories(user_id,id)
);

create table public.loan_payments (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 loan_id uuid not null,
 request_id uuid not null,
 paid_at timestamptz not null check (isfinite(paid_at)),
 installment integer check (installment between 1 and 600),
 from_account_id uuid not null,
 principal_minor bigint not null check (principal_minor>=0),
 interest_minor bigint not null check (interest_minor>=0),
 principal_transaction_id uuid,
 interest_transaction_id uuid,
 interest_category_id uuid,
 created_at timestamptz not null default now(),
 unique(user_id,request_id),
 unique(user_id,principal_transaction_id),
 unique(user_id,interest_transaction_id),
 check (principal_minor+interest_minor>0),
 check ((principal_minor=0)=(principal_transaction_id is null)),
 check ((interest_minor=0)=(interest_transaction_id is null)),
 check ((interest_minor=0)=(interest_category_id is null)),
 foreign key(user_id,loan_id) references public.loans(user_id,id),
 foreign key(user_id,from_account_id) references public.financial_accounts(user_id,id),
 foreign key(user_id,principal_transaction_id) references public.transactions(user_id,id),
 foreign key(user_id,interest_transaction_id) references public.transactions(user_id,id),
 foreign key(user_id,interest_category_id) references public.categories(user_id,id)
);
create index loan_payments_loan_idx on public.loan_payments(user_id,loan_id,paid_at);

alter table public.loans enable row level security;
alter table public.loan_payments enable row level security;
revoke all on public.loans,public.loan_payments from public,anon,authenticated;
grant select on public.loans,public.loan_payments to authenticated;
create policy loans_owner_read on public.loans for select to authenticated using ((select auth.uid())=user_id);
create policy loan_payments_owner_read on public.loan_payments for select to authenticated using ((select auth.uid())=user_id);
create trigger loans_immutable before update or delete on public.loans
 for each row execute function public.reject_ledger_mutation();
create trigger loans_no_truncate before truncate on public.loans
 for each statement execute function public.reject_ledger_mutation();
create trigger loan_payments_immutable before update or delete on public.loan_payments
 for each row execute function public.reject_ledger_mutation();
create trigger loan_payments_no_truncate before truncate on public.loan_payments
 for each statement execute function public.reject_ledger_mutation();

create function private.loan_text(p jsonb,p_key text,p_max integer) returns text
language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p->p_key)='string' and length(trim(p->>p_key)) between 1 and p_max then trim(p->>p_key) end
$$;

create function public.register_loan(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 request uuid;
 loan_name text := private.loan_text(p,'name',100);
 lender_name text := coalesce(private.loan_text(p,'lender',100),'');
 principal bigint;
 balance bigint;
 rate numeric;
 starts date;
 term integer;
 pay_day integer;
 balance_at timestamptz;
 repay_id uuid;
 interest_category uuid;
 new_account uuid;
 new_loan uuid;
 previous public.loans%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  principal := case when p->>'original_principal_minor' ~ '^[1-9][0-9]{0,15}$' then (p->>'original_principal_minor')::bigint end;
  balance := case when p->>'balance_minor' ~ '^[1-9][0-9]{0,15}$' then (p->>'balance_minor')::bigint end;
  rate := case when p->>'annual_rate' ~ '^[0-9]{1,3}(\.[0-9]{1,4})?$' then (p->>'annual_rate')::numeric end;
  starts := (p->>'start_date')::date;
  term := case when p->>'term_months' ~ '^[1-9][0-9]{0,2}$' then (p->>'term_months')::integer end;
  pay_day := case when p->>'payment_day' ~ '^[1-9][0-9]?$' then (p->>'payment_day')::integer end;
  balance_at := (p->>'balance_at')::timestamptz;
  repay_id := (p->>'repayment_account_id')::uuid;
  interest_category := (p->>'interest_category_id')::uuid;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if request is null or loan_name is null or principal is null or balance is null or balance>principal
  or rate is null or rate>100 or starts is null or starts not between date '1900-01-01' and date '9990-12-31'
  or term is null or term>600 or pay_day is null or pay_day>31
  or p->>'method' is null or p->>'method' not in ('equal_payment','equal_principal','bullet')
  or balance_at is null or not isfinite(balance_at) or balance_at>statement_timestamp()
  or balance_at<starts::timestamp at time zone 'Asia/Seoul' or repay_id is null or interest_category is null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;

 perform pg_advisory_xact_lock(hashtextextended('loan_request:'||uid::text||':'||request::text,0));
 select * into previous from public.loans where user_id=uid and request_id=request;
 if found then
  if previous.name<>loan_name or previous.original_principal_minor<>principal or previous.annual_rate<>rate
   or previous.method<>p->>'method' or previous.start_date<>starts or previous.term_months<>term
   or previous.payment_day<>pay_day or previous.repayment_account_id<>repay_id or previous.interest_category_id<>interest_category then
   raise exception 'LOAN_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('loan_id',previous.id,'account_id',previous.account_id,'replayed',true);
 end if;

 perform 1 from public.financial_accounts where user_id=uid and id=repay_id and kind='asset' and currency='KRW' and active;
 if not found then raise exception 'REPAYMENT_ACCOUNT_INVALID' using errcode='22023'; end if;
 perform 1 from public.categories c join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id
  where c.user_id=uid and c.id=interest_category and c.transaction_type='expense' and c.is_active and a.kind='expense' and a.currency='KRW';
 if not found then raise exception 'INTEREST_CATEGORY_INVALID' using errcode='22023'; end if;
 if exists (select 1 from public.loans l where l.user_id=uid and lower(l.name)=lower(loan_name)) then
  raise exception 'LOAN_NAME_TAKEN' using errcode='23505';
 end if;

 insert into public.financial_accounts(user_id,name,kind,currency) values(uid,loan_name,'liability','KRW') returning id into new_account;
 perform public.record_account_opening_balance(new_account,balance::text,balance_at);
 update public.financial_accounts set active=false where user_id=uid and id=new_account;
 insert into public.loans(user_id,account_id,request_id,name,lender,original_principal_minor,annual_rate,method,start_date,
  term_months,payment_day,repayment_account_id,interest_category_id)
 values(uid,new_account,request,loan_name,lender_name,principal,rate,p->>'method',starts,term,pay_day,repay_id,interest_category)
 returning id into new_loan;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'loan',new_loan,'register',jsonb_build_object('account_id',new_account,'balance_minor',balance::text,'balance_at',balance_at));
 return jsonb_build_object('loan_id',new_loan,'account_id',new_account,'replayed',false);
end;
$$;

create function public.record_loan_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 request uuid;
 loan public.loans%rowtype;
 paid timestamptz;
 principal bigint;
 interest bigint;
 from_id uuid;
 part integer;
 opened timestamptz;
 balance_then numeric;
 balance_now numeric;
 expense_id uuid;
 principal_tx uuid;
 interest_tx uuid;
 payment_id uuid;
 previous public.loan_payments%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  paid := (p->>'paid_at')::timestamptz;
  principal := case when p->>'principal_minor' ~ '^(0|[1-9][0-9]{0,15})$' then (p->>'principal_minor')::bigint end;
  interest := case when p->>'interest_minor' ~ '^(0|[1-9][0-9]{0,15})$' then (p->>'interest_minor')::bigint end;
  part := case when p->>'installment' is null then null when p->>'installment' ~ '^[1-9][0-9]{0,2}$' then (p->>'installment')::integer else -1 end;
  from_id := (p->>'from_account_id')::uuid;
  select * into loan from public.loans where user_id=uid and id=(p->>'loan_id')::uuid for update;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if not found then raise exception 'LOAN_NOT_FOUND' using errcode='P0002'; end if;
 from_id := coalesce(from_id,loan.repayment_account_id);
 if request is null or paid is null or not isfinite(paid) or paid>statement_timestamp() or principal is null or interest is null
  or principal+interest=0 or part=-1 or part>loan.term_months then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;

 select * into previous from public.loan_payments where user_id=uid and request_id=request;
 if found then
  if previous.loan_id<>loan.id or previous.paid_at<>paid or previous.principal_minor<>principal or previous.interest_minor<>interest
   or previous.from_account_id<>from_id or previous.installment is distinct from part then
   raise exception 'LOAN_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('payment_id',previous.id,'principal_transaction_id',previous.principal_transaction_id,
   'interest_transaction_id',previous.interest_transaction_id,'replayed',true);
 end if;

 perform 1 from public.financial_accounts where user_id=uid and id=from_id and kind='asset' and currency='KRW' and active;
 if not found then raise exception 'REPAYMENT_ACCOUNT_INVALID' using errcode='22023'; end if;
 select effective_at into opened from public.account_opening_balances where user_id=uid and account_id=loan.account_id;
 if paid<=opened then raise exception 'LOAN_PAYMENT_BEFORE_BALANCE' using errcode='22023'; end if;
 select c.balance into balance_then from public.calculate_account_balance(loan.account_id,paid) c;
 select c.balance into balance_now from public.calculate_account_balance(loan.account_id,statement_timestamp()) c;
 if principal>least(balance_then,balance_now) then raise exception 'LOAN_PRINCIPAL_EXCEEDS_BALANCE' using errcode='22023'; end if;

 if principal>0 then
  principal_tx := public.post_derived_account_entry(uid,'loan_repayment',principal,paid,loan.account_id,from_id,'대출 원금 상환 · '||loan.name);
 end if;
 if interest>0 then
  select a.id into expense_id from public.categories c join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id
   where c.user_id=uid and c.id=loan.interest_category_id and a.kind='expense' and a.currency='KRW';
  if not found then raise exception 'INTEREST_CATEGORY_INVALID' using errcode='22023'; end if;
  interest_tx := public.post_derived_account_entry(uid,'loan_interest',interest,paid,expense_id,from_id,'대출 이자 · '||loan.name);
 end if;
 insert into public.loan_payments(user_id,loan_id,request_id,paid_at,installment,from_account_id,principal_minor,interest_minor,
  principal_transaction_id,interest_transaction_id,interest_category_id)
 values(uid,loan.id,request,paid,part,from_id,principal,interest,principal_tx,interest_tx,
  case when interest>0 then loan.interest_category_id end)
 returning id into payment_id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'loan',loan.id,'payment',jsonb_build_object('payment_id',payment_id,'principal_minor',principal::text,
  'interest_minor',interest::text,'paid_at',paid));
 return jsonb_build_object('payment_id',payment_id,'principal_transaction_id',principal_tx,
  'interest_transaction_id',interest_tx,'replayed',false);
end;
$$;

-- Everything the assets page needs in one read: balances, loans with repayments, and month-end net assets.
create function public.asset_workspace() returns jsonb
language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object(
  'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'kind',b.kind,'balance_minor',b.balance_minor,
    'opening_at',b.opening_effective_at,'loan',exists(select 1 from public.loans l where l.user_id=(select auth.uid()) and l.account_id=b.id))
    order by b.kind,b.name,b.id) from public.list_account_balances() b),'[]'),
  'loans',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'account_id',l.account_id,'name',l.name,'lender',l.lender,
    'original_principal_minor',l.original_principal_minor::text,'annual_rate',l.annual_rate::text,'method',l.method,
    'start_date',l.start_date,'term_months',l.term_months,'payment_day',l.payment_day,
    'repayment_account_id',l.repayment_account_id,'interest_category_id',l.interest_category_id,
    'opening_minor',o.amount_minor::text,'opening_at',o.effective_at,
    'balance_minor',(select c.balance::text from public.calculate_account_balance(l.account_id,statement_timestamp()) c))
    order by l.start_date,l.name) from public.loans l
    join public.account_opening_balances o on o.user_id=l.user_id and o.account_id=l.account_id
    where l.user_id=(select auth.uid())),'[]'),
  'payments',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'loan_id',p.loan_id,'paid_at',p.paid_at,'installment',p.installment,
    'from_account_id',p.from_account_id,'principal_minor',p.principal_minor::text,'interest_minor',p.interest_minor::text)
    order by p.paid_at,p.id) from public.loan_payments p where p.user_id=(select auth.uid())),'[]'),
  'categories',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by c.name)
    from public.categories c join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id
    where c.user_id=(select auth.uid()) and a.kind='expense' and a.currency='KRW' and c.transaction_type='expense' and c.is_active),'[]'),
  'closings',coalesce((select jsonb_agg(jsonb_build_object('month',to_char(m.closing_month,'YYYY-MM'),
    'net_minor',m.snapshot->>'known_net_assets_minor') order by m.closing_month)
    from (select distinct on (closing_month) closing_month,snapshot from public.monthly_financial_closings
     where user_id=(select auth.uid()) order by closing_month,version desc) m),'[]'))
$$;

revoke all on function private.loan_text(jsonb,text,integer) from public,anon,authenticated;
revoke all on function public.register_loan(jsonb),public.record_loan_payment(jsonb),public.asset_workspace() from public,anon;
grant execute on function public.register_loan(jsonb),public.record_loan_payment(jsonb),public.asset_workspace() to authenticated;

-- Ledger guards: loan postings are derived entries tied to loan_payments.
-- From 20261125031233_reverse_confirmed_purchases.sql
create or replace function public.require_open_ledger_posting() returns trigger
language plpgsql set search_path = '' as $$
declare posting_kind text; draft_status text;
begin
 select kind into posting_kind from public.transactions where user_id=new.user_id and id=new.transaction_id;
 if posting_kind in ('opening_balance','card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment','purchase_reversal',
  'loan_repayment','loan_interest') then
  if tg_table_name='ledger_entries' then
   perform 1 from public.transactions where user_id=new.user_id and id=new.transaction_id for no key update;
   if not exists (select 1 from public.account_opening_balances where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.account_movements where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.purchase_reversals where user_id=new.user_id and transaction_id=new.transaction_id)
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
-- From 20261125031233_reverse_confirmed_purchases.sql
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

-- Interest is categorized spending, reported with transfer fees.
create or replace view public.reporting_fee_categories with (security_invoker=true) as
 select f.user_id,f.transaction_id,coalesce(o.category_id,f.category_id) as category_id
 from public.transfer_fees f left join public.transaction_category_overrides o
 on o.user_id=f.user_id and o.transaction_id=f.transaction_id and o.source_category_id=f.category_id
 union all
 select p.user_id,p.interest_transaction_id,coalesce(o.category_id,p.interest_category_id)
 from public.loan_payments p left join public.transaction_category_overrides o
 on o.user_id=p.user_id and o.transaction_id=p.interest_transaction_id and o.source_category_id=p.interest_category_id
 where p.interest_transaction_id is not null;

-- From 20261126044034_category_catalog.sql
create or replace function public.summarize_confirmed_purchases(p_month date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
 uid uuid := auth.uid();
 period_start timestamptz;
 period_end timestamptz;
 summary jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_month is null or p_month not between date '1900-01-01' and date '9998-12-01' or extract(day from p_month)<>1
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 period_start := p_month::timestamp at time zone 'Asia/Seoul';
 period_end := (p_month+interval '1 month') at time zone 'Asia/Seoul';

 with activity as materialized (
  select t.id,t.kind,t.amount_minor,
   exists (select 1 from public.purchase_reversals r where r.user_id=uid and r.original_purchase_id=t.id) as reversed
  from public.transactions t where t.user_id=uid and t.currency='KRW'
   and t.kind<>'opening_balance' and t.occurred_at>=period_start and t.occurred_at<period_end
 ), spending as (
  select a.id as purchase_id,null::bigint as refund_minor from activity a
   where a.kind in ('purchase_credit','purchase_debit','purchase_cash') and not a.reversed
  union all
  select m.original_purchase_id,a.amount_minor from activity a
  join public.account_movements m on m.user_id=uid and m.transaction_id=a.id
  where a.kind='purchase_refund' and not exists (
   select 1 from public.refund_allocations r where r.user_id=uid and r.transaction_id=a.id
  )
 ), category_amounts as (
  select s.category_id,case when p.refund_minor is null then s.amount_minor else -p.refund_minor end as amount_minor
  from spending p join public.reporting_purchase_categories s on s.user_id=uid and s.transaction_id=p.purchase_id
  union all
  select r.category_id,-r.amount_minor from activity a
  join public.reporting_refund_categories r on r.user_id=uid and r.transaction_id=a.id where a.kind='purchase_refund'
  union all
  select f.category_id,a.amount_minor from activity a
  join public.reporting_fee_categories f on f.user_id=uid and f.transaction_id=a.id where a.kind in ('transfer_fee','loan_interest')
 ), categories as (
  select c.id,c.name,sum(items.amount_minor)::text as amount_minor
  from category_amounts items join public.categories c on c.user_id=uid and c.id=items.category_id
  group by c.id,c.name
 ), accounts as (
  select a.id,a.name,a.kind,sum(case when (a.kind='asset' and e.side='debit') or (a.kind='liability' and e.side='credit')
   then e.amount_minor else -e.amount_minor end)::text as change_minor
  from activity p join public.ledger_entries e on e.user_id=uid and e.transaction_id=p.id
  join public.financial_accounts a on a.user_id=uid and a.id=e.account_id
  where a.kind in ('asset','liability') and a.currency='KRW' group by a.id,a.name,a.kind
 ), totals as (
  select count(*) filter(where a.kind in ('purchase_credit','purchase_debit','purchase_cash') and not a.reversed) as purchase_count,
   coalesce(sum(a.amount_minor) filter(where a.kind in ('purchase_credit','purchase_debit','purchase_cash') and not a.reversed),0) as gross,
   coalesce(sum(a.amount_minor) filter(where a.kind='purchase_refund'),0) as refunds,
   coalesce(sum(a.amount_minor) filter(where a.kind in ('transfer_fee','loan_interest')),0) as fees
  from activity a
 )
 select jsonb_build_object('month',to_char(p_month,'YYYY-MM'),'currency','KRW',
  'purchase_count',t.purchase_count,'spending_minor',(t.gross+t.fees-t.refunds)::text,
  'gross_spending_minor',t.gross::text,'refund_minor',t.refunds::text,'fee_minor',t.fees::text,
  'categories',coalesce((select jsonb_agg(to_jsonb(c) order by c.name,c.id) from categories c),'[]'::jsonb),
  'accounts',coalesce((select jsonb_agg(to_jsonb(a) order by a.kind,a.name,a.id) from accounts a),'[]'::jsonb))
 into summary from totals t;
 return summary;
end;
$$;
-- From 20261202235629_period_reports.sql
create or replace function public.calculate_monthly_closing_snapshot(p_month date) returns jsonb
language sql stable security invoker set search_path='' as $$
 with bounds as (select p_month::timestamp at time zone 'Asia/Seoul' as lo,
 (p_month + interval '1 month') at time zone 'Asia/Seoul' as hi),
 income as (select a.id,a.name,sum(case when e.side='credit' then e.amount_minor else -e.amount_minor end)::text amount_minor,
 count(distinct t.id) count from public.transactions t join public.ledger_entries e on (t.user_id,t.id)=(e.user_id,e.transaction_id)
 join public.financial_accounts a on (e.user_id,e.account_id)=(a.user_id,a.id) cross join bounds
 where t.user_id=(select auth.uid()) and a.kind='income' and e.currency='KRW' and t.kind<>'opening_balance'
 and t.occurred_at>=lo and t.occurred_at<hi group by a.id,a.name),
 opening as (select a.id,a.name,a.kind,c.balance::text balance_minor from public.financial_accounts a cross join bounds
 cross join lateral public.calculate_account_balance(a.id,lo-interval '1 microsecond') c
 where a.user_id=(select auth.uid()) and a.kind in ('asset','liability') and a.currency='KRW' and c.balance is not null),
 activity as (select t.id,t.kind from public.transactions t cross join bounds where t.user_id=(select auth.uid())
 and t.currency='KRW' and t.occurred_at>=lo and t.occurred_at<hi),
 links as (select a.id,c.category_id from activity a join public.reporting_purchase_categories c on c.user_id=(select auth.uid()) and c.transaction_id=a.id
 where a.kind in ('purchase_cash','purchase_debit','purchase_credit') and not exists(select from public.purchase_reversals r where r.user_id=(select auth.uid()) and r.original_purchase_id=a.id)
 union all select a.id,c.category_id from activity a join public.reporting_refund_categories c on c.user_id=(select auth.uid()) and c.transaction_id=a.id where a.kind='purchase_refund'
 union all select a.id,c.category_id from activity a join public.account_movements m on m.transaction_id=a.id and m.user_id=(select auth.uid())
 join public.reporting_purchase_categories c on c.transaction_id=m.original_purchase_id and c.user_id=m.user_id
 where a.kind='purchase_refund' and not exists(select from public.refund_allocations r where r.user_id=m.user_id and r.transaction_id=a.id)
 union all select a.id,c.category_id from activity a join public.reporting_fee_categories c on c.user_id=(select auth.uid()) and c.transaction_id=a.id where a.kind in ('transfer_fee','loan_interest')),
 movements as (select e.account_id,a.kind,sum(case when (ac.kind='liability')=(e.side='credit') then e.amount_minor else -e.amount_minor end)::text amount
 from activity a join public.ledger_entries e on e.transaction_id=a.id and e.user_id=(select auth.uid())
 join public.financial_accounts ac on ac.id=e.account_id and ac.user_id=e.user_id where ac.kind in ('asset','liability') group by e.account_id,a.kind),
 book as (select public.read_investment_workspace('analysis') b)
 select public.monthly_statement_snapshot(p_month) || jsonb_build_object('policy',2,
 'category_counts',coalesce((select jsonb_object_agg(category_id,n) from (select category_id,count(distinct id) n from links group by category_id) counts),'{}'),
 'movements',coalesce((select jsonb_agg(to_jsonb(m) order by account_id,kind) from movements m),'[]'),
 'income',coalesce((select jsonb_agg(to_jsonb(i) order by id) from income i),'[]'),
 'opening',coalesce((select jsonb_agg(to_jsonb(o) order by id) from opening o),'[]'),
 'investment',jsonb_build_object('accounts',b->'accounts',
 'events',coalesce((select jsonb_agg(e order by ord) from jsonb_array_elements(b->'events') with ordinality as items(e,ord) where (e->>'at')::timestamptz<hi),'[]'),
 'quotes',coalesce((select jsonb_agg(q order by q->>'at',q->>'key') from jsonb_array_elements(b->'quotes') q where (q->>'at')::timestamptz<hi and (q->>'at')::timestamptz>=lo-interval '8 days'),'[]')))
 from bounds cross join book
$$;
-- From 20261126073014_monthly_budget_workspace.sql
create or replace function private.budget_daily_spending(p_from date,p_until date) returns jsonb
language sql stable set search_path='' as $$
 with activity as materialized (
  select t.*, (t.occurred_at at time zone 'Asia/Seoul')::date as day,exists (
    select 1 from public.purchase_reversals r where r.user_id=t.user_id and r.original_purchase_id=t.id) as reversed
  from public.transactions t where t.user_id=(select auth.uid()) and t.currency='KRW'
    and t.kind in ('purchase_credit','purchase_debit','purchase_cash','purchase_refund','transfer_fee','loan_interest')
    and t.occurred_at>=p_from::timestamp at time zone 'Asia/Seoul'
    and t.occurred_at<p_until::timestamp at time zone 'Asia/Seoul'
 ), purchases as (
  select a.day,a.id as purchase_id,null::bigint as refund from activity a
  where a.kind in ('purchase_credit','purchase_debit','purchase_cash') and not a.reversed
  union all
  select a.day,m.original_purchase_id,a.amount_minor from activity a
  join public.account_movements m on m.user_id=a.user_id and m.transaction_id=a.id
  where a.kind='purchase_refund' and not exists (
    select 1 from public.refund_allocations r where r.user_id=a.user_id and r.transaction_id=a.id)
 ), entries as (
  select p.day,c.category_id,case when p.refund is null then c.amount_minor else -p.refund end as amount,p.purchase_id
  from purchases p join public.reporting_purchase_categories c on c.user_id=(select auth.uid()) and c.transaction_id=p.purchase_id
  union all
  select a.day,c.category_id,-c.amount_minor,m.original_purchase_id from activity a
  join public.reporting_refund_categories c on c.user_id=a.user_id and c.transaction_id=a.id
  join public.account_movements m on m.user_id=a.user_id and m.transaction_id=a.id
  where a.kind='purchase_refund'
  union all
  select a.day,c.category_id,a.amount_minor,null from activity a
  join public.reporting_fee_categories c on c.user_id=a.user_id and c.transaction_id=a.id where a.kind in ('transfer_fee','loan_interest')
 ), classified as (
  select e.*, (l.transaction_id is not null or exists (
   select 1 from public.recurring_service_revisions revision
   where revision.user_id=t.user_id and revision.currency=t.currency and revision.account_id=p.payment_account_id
     and (private.recurring_name(t.merchant)=private.recurring_name(revision.name) or exists (
       select 1 from unnest(revision.aliases) alias where private.recurring_name(t.merchant)=private.recurring_name(alias)))
  )) as recurring
  from entries e left join public.recurring_transaction_links l on l.user_id=(select auth.uid()) and l.transaction_id=e.purchase_id
  left join public.transactions t on t.user_id=(select auth.uid()) and t.id=e.purchase_id
  left join public.pending_transactions p on p.user_id=t.user_id and p.id=t.source_pending_id
 ), daily as (
  select day,category_id,sum(amount)::text as amount_minor,
    coalesce(sum(amount) filter(where not recurring),0)::text as variable_minor,
    bool_or(not recurring and amount>0) as variable_day
  from classified group by day,category_id
  union all
  select day,null,sum(case when kind='purchase_refund' then -amount_minor else amount_minor end)::text,'0',false
  from activity where not reversed group by day
 )
 select coalesce(jsonb_agg(to_jsonb(daily) order by day,category_id),'[]'::jsonb) from daily
$$;

-- Loan accounts are not cards.
-- From 20261202235619_card_statement_workspace.sql
create or replace function public.statement_workspace(p_month date,p_analysis boolean default false) returns jsonb language sql stable security invoker set search_path='' as $$
with statements as (
 select s.*,a.name card,coalesce((select sum(x.amount_minor) from public.card_statement_payments x where x.user_id=s.user_id and x.statement_id=s.id),0) paid
 from public.card_statements s join public.financial_accounts a on a.id=s.card_id and a.user_id=s.user_id
 where s.user_id=auth.uid() and s.statement_month between (p_month-interval '5 months') and p_month
)
select jsonb_build_object(
 'cycles',(select coalesce(jsonb_agg(to_jsonb(c)),'[]') from (select distinct on (card_id) card_id,to_char(statement_month,'YYYY-MM') as "month",period_start as "start",period_end as "end",due_on as due,bank_id from public.card_statements where user_id=auth.uid() and statement_month<p_month order by card_id,statement_month desc) c),
 'accounts',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'kind',kind)),'[]') from public.financial_accounts a where user_id=auth.uid() and currency='KRW' and kind in ('asset','liability')
  and not exists (select 1 from public.loans l where l.user_id=a.user_id and l.account_id=a.id)),
 'rows',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'card_id',card_id,'month',to_char(statement_month,'YYYY-MM'),'due',due_on,'start',period_start,'end',period_end,'bank_id',bank_id,'source',source,'billed',coalesce(reported_minor,billed_minor)::text,'stage',stage,'revision',revision,'corrected',corrected,'benefit',benefit_minor::text,'items',items,'hash',file_hash,'paid',paid::text) order by due_on),'[]') from statements where statement_month=p_month),
 'history',case when p_analysis then (select coalesce(jsonb_agg(jsonb_build_object('month',to_char(statement_month,'YYYY-MM'),'card_id',card_id,'billed',billed_minor::text,'paid',paid::text)),'[]') from statements where stage='confirmed') else '[]'::jsonb end,
 'payments',(select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'card_id',m.debit_account_id,'bank',m.credit_account_id,'date',(t.occurred_at at time zone 'Asia/Seoul')::date,'amount',t.amount_minor::text,'links',coalesce((select jsonb_object_agg(x.statement_id::text,x.amount_minor::text) from public.card_statement_payments x where x.user_id=t.user_id and x.payment_id=t.id),'{}'))),'[]')
 from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id where t.user_id=auth.uid() and t.kind='card_payment' and (t.occurred_at between p_month-interval '2 months' and p_month+interval '2 months' or exists(select from public.card_statement_payments x join statements s on s.id=x.statement_id where x.user_id=t.user_id and x.payment_id=t.id and s.statement_month=p_month))),
  'future',case when p_analysis then (select case when bool_or((public.get_card_installment_plan(p.purchase_id)->>'needs_review')::boolean) then null else coalesce(sum(p.principal_minor/p.payment_count + case when n<=mod(p.principal_minor,p.payment_count) then 1 else 0 end),0)::text end
 from public.card_installment_plans p cross join lateral generate_series(1,p.payment_count) n
 where p.user_id=auth.uid() and p.first_month+make_interval(months=>n-1)>p_month
 and not exists(select from public.purchase_reversals r where r.user_id=p.user_id and r.original_purchase_id=p.purchase_id)) end,
 'installments',public.list_card_installments(p_month))
$$;
