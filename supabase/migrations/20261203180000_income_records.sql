-- Q55~Q58, Q65: income is posted to the ledger. A receipt debits a KRW asset account and credits the income account
-- of its income category; a mistake is corrected by a reversal posted on the original date, never by editing.
-- Recurring incomes (salary day etc.) are expectations: they post nothing until a receipt is recorded against a month.

alter table public.transactions drop constraint transactions_source_matches_kind,
 add constraint transactions_source_matches_kind check (
  (kind in ('opening_balance','card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment','purchase_reversal',
   'loan_repayment','loan_interest','income','income_reversal') and source_pending_id is null)
  or (kind in ('purchase_credit','purchase_debit','purchase_cash') and source_pending_id is not null));

-- Income categories carry no account of their own; the first receipt creates one named after the category.
create table public.income_category_accounts (
 user_id uuid not null,
 category_id uuid not null,
 account_id uuid not null,
 primary key(user_id,category_id),
 unique(user_id,account_id),
 foreign key(user_id,category_id) references public.categories(user_id,id),
 foreign key(user_id,account_id) references public.financial_accounts(user_id,id)
);

create table public.recurring_incomes (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 request_id uuid not null,
 name text not null check (length(trim(name)) between 1 and 100),
 category_id uuid not null,
 account_id uuid not null,
 amount_minor bigint not null check (amount_minor>0),
 day_of_month integer not null check (day_of_month between 1 and 31),
 starts_on date not null check (starts_on between date '1900-01-01' and date '9990-12-01' and extract(day from starts_on)=1),
 active boolean not null default true,
 version integer not null default 1 check (version>=1),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(user_id,id),
 unique(user_id,request_id),
 foreign key(user_id,category_id) references public.categories(user_id,id),
 foreign key(user_id,account_id) references public.financial_accounts(user_id,id)
);

create table public.income_records (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 request_id uuid not null,
 transaction_id uuid not null,
 category_id uuid not null,
 account_id uuid not null,
 income_account_id uuid not null,
 amount_minor bigint not null check (amount_minor>0),
 received_at timestamptz not null check (isfinite(received_at)),
 payer text not null default '' check (length(payer)<=100),
 memo text not null default '' check (length(memo)<=200),
 recurring_id uuid,
 recurring_month date check (extract(day from recurring_month)=1),
 created_at timestamptz not null default now(),
 unique(user_id,id),
 unique(user_id,request_id),
 unique(user_id,transaction_id),
 check ((recurring_id is null)=(recurring_month is null)),
 foreign key(user_id,transaction_id) references public.transactions(user_id,id),
 foreign key(user_id,category_id) references public.categories(user_id,id),
 foreign key(user_id,account_id) references public.financial_accounts(user_id,id),
 foreign key(user_id,income_account_id) references public.financial_accounts(user_id,id),
 foreign key(user_id,recurring_id) references public.recurring_incomes(user_id,id)
);
create index income_records_time_idx on public.income_records(user_id,received_at);
create index income_records_recurring_idx on public.income_records(user_id,recurring_id,recurring_month);

create table public.income_reversals (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 request_id uuid not null,
 income_id uuid not null,
 transaction_id uuid not null,
 reason text not null check (length(trim(reason)) between 1 and 200),
 created_at timestamptz not null default now(),
 unique(user_id,request_id),
 unique(user_id,income_id),
 unique(user_id,transaction_id),
 foreign key(user_id,income_id) references public.income_records(user_id,id),
 foreign key(user_id,transaction_id) references public.transactions(user_id,id)
);

alter table public.income_category_accounts enable row level security;
alter table public.recurring_incomes enable row level security;
alter table public.income_records enable row level security;
alter table public.income_reversals enable row level security;
revoke all on public.income_category_accounts,public.recurring_incomes,public.income_records,public.income_reversals
 from public,anon,authenticated;
grant select on public.income_category_accounts,public.recurring_incomes,public.income_records,public.income_reversals to authenticated;
create policy income_category_accounts_owner_read on public.income_category_accounts for select to authenticated using ((select auth.uid())=user_id);
create policy recurring_incomes_owner_read on public.recurring_incomes for select to authenticated using ((select auth.uid())=user_id);
create policy income_records_owner_read on public.income_records for select to authenticated using ((select auth.uid())=user_id);
create policy income_reversals_owner_read on public.income_reversals for select to authenticated using ((select auth.uid())=user_id);
create trigger income_category_accounts_immutable before update or delete on public.income_category_accounts
 for each row execute function public.reject_ledger_mutation();
create trigger income_category_accounts_no_truncate before truncate on public.income_category_accounts
 for each statement execute function public.reject_ledger_mutation();
create trigger income_records_immutable before update or delete on public.income_records
 for each row execute function public.reject_ledger_mutation();
create trigger income_records_no_truncate before truncate on public.income_records
 for each statement execute function public.reject_ledger_mutation();
create trigger income_reversals_immutable before update or delete on public.income_reversals
 for each row execute function public.reject_ledger_mutation();
create trigger income_reversals_no_truncate before truncate on public.income_reversals
 for each statement execute function public.reject_ledger_mutation();

create function private.income_text(p jsonb,p_key text,p_max integer) returns text
language sql immutable set search_path='' as $$
 select case when p->p_key is null or jsonb_typeof(p->p_key)='null' then ''
  when jsonb_typeof(p->p_key)='string' and length(trim(p->>p_key))<=p_max then trim(p->>p_key) end
$$;
revoke all on function private.income_text(jsonb,text,integer) from public,anon,authenticated;

-- An active income category of the caller, with its income account (created on first use).
create function private.income_account(p_user uuid,p_category uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare category_name text; account uuid;
begin
 select name into category_name from public.categories
  where user_id=p_user and id=p_category and transaction_type='income' and is_active;
 if not found then raise exception 'INCOME_CATEGORY_INVALID' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('income-account:' || p_user::text || ':' || p_category::text,0));
 select account_id into account from public.income_category_accounts where user_id=p_user and category_id=p_category;
 if found then return account; end if;
 insert into public.financial_accounts(user_id,name,kind,currency) values(p_user,category_name,'income','KRW') returning id into account;
 insert into public.income_category_accounts(user_id,category_id,account_id) values(p_user,p_category,account);
 return account;
end;
$$;
revoke all on function private.income_account(uuid,uuid) from public,anon,authenticated;

create function private.require_income_deposit(p_user uuid,p_account uuid) returns void
language plpgsql stable set search_path='' as $$
begin
 perform 1 from public.financial_accounts a where a.user_id=p_user and a.id=p_account and a.kind='asset' and a.currency='KRW' and a.active
  and not exists (select 1 from public.loans l where l.user_id=a.user_id and l.account_id=a.id);
 if not found then raise exception 'INCOME_ACCOUNT_INVALID' using errcode='22023'; end if;
end;
$$;
revoke all on function private.require_income_deposit(uuid,uuid) from public,anon,authenticated;

create function public.record_income(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 uid uuid := auth.uid();
 request uuid; category uuid; deposit uuid; amount bigint; received timestamptz;
 payer_text text; memo_text text; recurring uuid; month date;
 previous public.income_records%rowtype;
 plan public.recurring_incomes%rowtype;
 income_acct uuid; txid uuid; record_id uuid; label text;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  category := (p->>'category_id')::uuid;
  deposit := (p->>'account_id')::uuid;
  amount := case when p->>'amount_minor' ~ '^[1-9][0-9]{0,15}$' then (p->>'amount_minor')::bigint end;
  received := (p->>'received_at')::timestamptz;
  recurring := (p->>'recurring_id')::uuid;
  month := (p->>'recurring_month')::date;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 payer_text := private.income_text(p,'payer',100);
 memo_text := private.income_text(p,'memo',200);
 if request is null or category is null or deposit is null or amount is null or received is null or not isfinite(received)
  or received>statement_timestamp() or payer_text is null or memo_text is null
  or (recurring is null)<>(month is null) or extract(day from month)<>1 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('income:' || uid::text || ':' || request::text,0));
 select * into previous from public.income_records where user_id=uid and request_id=request;
 if found then
  if previous.category_id<>category or previous.account_id<>deposit or previous.amount_minor<>amount or previous.received_at<>received
   or previous.payer<>payer_text or previous.memo<>memo_text or previous.recurring_id is distinct from recurring
   or previous.recurring_month is distinct from month then
   raise exception 'INCOME_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('income_id',previous.id,'transaction_id',previous.transaction_id,'replayed',true);
 end if;

 perform private.require_income_deposit(uid,deposit);
 income_acct := private.income_account(uid,category);
 if recurring is not null then
  select * into plan from public.recurring_incomes where user_id=uid and id=recurring for update;
  if not found then raise exception 'RECURRING_INCOME_NOT_FOUND' using errcode='P0002'; end if;
  if month<plan.starts_on then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  if exists (select 1 from public.income_records r where r.user_id=uid and r.recurring_id=recurring and r.recurring_month=month
   and not exists (select 1 from public.income_reversals v where v.user_id=r.user_id and v.income_id=r.id)) then
   raise exception 'INCOME_ALREADY_RECEIVED' using errcode='23505';
  end if;
 end if;
 select coalesce(nullif(payer_text,''),name) into label from public.categories where user_id=uid and id=category;
 txid := public.post_derived_account_entry(uid,'income',amount,received,deposit,income_acct,label);
 insert into public.income_records(user_id,request_id,transaction_id,category_id,account_id,income_account_id,amount_minor,received_at,
  payer,memo,recurring_id,recurring_month)
 values(uid,request,txid,category,deposit,income_acct,amount,received,payer_text,memo_text,recurring,month)
 returning id into record_id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'income',record_id,'record',jsonb_build_object('transaction_id',txid,'amount_minor',amount::text,'received_at',received,
  'category_id',category,'account_id',deposit,'recurring_id',recurring,'recurring_month',month));
 return jsonb_build_object('income_id',record_id,'transaction_id',txid,'replayed',false);
end;
$$;

create function public.reverse_income(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 uid uuid := auth.uid();
 request uuid; target uuid; reason_text text;
 income public.income_records%rowtype;
 previous public.income_reversals%rowtype;
 txid uuid; reversal_id uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  target := (p->>'income_id')::uuid;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 reason_text := private.income_text(p,'reason',200);
 if request is null or target is null or reason_text is null or reason_text='' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select * into income from public.income_records where user_id=uid and id=target for update;
 if not found then raise exception 'INCOME_NOT_FOUND' using errcode='P0002'; end if;
 select * into previous from public.income_reversals where user_id=uid and (request_id=request or income_id=target);
 if found then
  if previous.request_id=request and previous.income_id=target and previous.reason=reason_text then
   return jsonb_build_object('reversal_id',previous.id,'transaction_id',previous.transaction_id,'replayed',true);
  end if;
  raise exception '%', case when previous.request_id=request then 'INCOME_REQUEST_CONFLICT' else 'INCOME_ALREADY_REVERSED' end
   using errcode='23505';
 end if;
 txid := public.post_derived_account_entry(uid,'income_reversal',income.amount_minor,income.received_at,income.income_account_id,
  income.account_id,'수입 취소 · '||coalesce(nullif(income.payer,''),(select name from public.categories where user_id=uid and id=income.category_id)));
 insert into public.income_reversals(user_id,request_id,income_id,transaction_id,reason)
 values(uid,request,target,txid,reason_text) returning id into reversal_id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'income',target,'reverse',jsonb_build_object('transaction_id',txid,'reason',reason_text,'amount_minor',income.amount_minor::text));
 return jsonb_build_object('reversal_id',reversal_id,'transaction_id',txid,'replayed',false);
end;
$$;

create function public.save_recurring_income(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 uid uuid := auth.uid();
 target uuid; request uuid; expected integer; name_text text; category uuid; deposit uuid; amount bigint; pay_day integer;
 starts date; want_active boolean;
 existing public.recurring_incomes%rowtype;
 saved public.recurring_incomes%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  target := (p->>'id')::uuid;
  request := (p->>'request_id')::uuid;
  expected := case when p->>'expected_version' ~ '^[1-9][0-9]{0,8}$' then (p->>'expected_version')::integer end;
  category := (p->>'category_id')::uuid;
  deposit := (p->>'account_id')::uuid;
  amount := case when p->>'amount_minor' ~ '^[1-9][0-9]{0,15}$' then (p->>'amount_minor')::bigint end;
  pay_day := case when p->>'day_of_month' ~ '^[1-9][0-9]?$' then (p->>'day_of_month')::integer end;
  starts := (p->>'starts_on')::date;
  want_active := coalesce((p->>'active')::boolean,true);
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 name_text := private.income_text(p,'name',100);
 if name_text is null or name_text='' or category is null or deposit is null or amount is null or pay_day is null or pay_day>31
  or (target is null and (request is null or starts is null or extract(day from starts)<>1))
  or (target is not null and expected is null) then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform private.require_income_deposit(uid,deposit);
 perform 1 from public.categories where user_id=uid and id=category and transaction_type='income' and is_active;
 if not found then raise exception 'INCOME_CATEGORY_INVALID' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('recurring-income-names:' || uid::text,0));

 if target is null then
  select * into existing from public.recurring_incomes where user_id=uid and request_id=request;
  if found then
   if existing.version<>1 or existing.name<>name_text or existing.category_id<>category or existing.account_id<>deposit
    or existing.amount_minor<>amount or existing.day_of_month<>pay_day or existing.starts_on<>starts then
    raise exception 'INCOME_REQUEST_CONFLICT' using errcode='23505';
   end if;
   return to_jsonb(existing) || jsonb_build_object('amount_minor',existing.amount_minor::text,'replayed',true);
  end if;
  if exists (select 1 from public.recurring_incomes where user_id=uid and active and lower(name)=lower(name_text)) then
   raise exception 'RECURRING_INCOME_NAME_TAKEN' using errcode='23505';
  end if;
  insert into public.recurring_incomes(user_id,request_id,name,category_id,account_id,amount_minor,day_of_month,starts_on)
  values(uid,request,name_text,category,deposit,amount,pay_day,starts) returning * into saved;
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(uid,'recurring_income',saved.id,'create',jsonb_build_object('name',name_text,'amount_minor',amount::text,'day_of_month',pay_day));
 else
  select * into existing from public.recurring_incomes where user_id=uid and id=target for update;
  if not found then raise exception 'RECURRING_INCOME_NOT_FOUND' using errcode='P0002'; end if;
  if existing.version<>expected then raise exception 'RECURRING_INCOME_VERSION_CONFLICT' using errcode='40001'; end if;
  if want_active and exists (select 1 from public.recurring_incomes where user_id=uid and active and id<>target and lower(name)=lower(name_text)) then
   raise exception 'RECURRING_INCOME_NAME_TAKEN' using errcode='23505';
  end if;
  update public.recurring_incomes set name=name_text,category_id=category,account_id=deposit,amount_minor=amount,day_of_month=pay_day,
   active=want_active,version=version+1,updated_at=now()
  where user_id=uid and id=target returning * into saved;
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(uid,'recurring_income',target,'update',jsonb_build_object(
   'before',jsonb_build_object('name',existing.name,'amount_minor',existing.amount_minor::text,'day_of_month',existing.day_of_month,
    'category_id',existing.category_id,'account_id',existing.account_id,'active',existing.active),
   'after',jsonb_build_object('name',saved.name,'amount_minor',saved.amount_minor::text,'day_of_month',saved.day_of_month,
    'category_id',saved.category_id,'account_id',saved.account_id,'active',saved.active)));
 end if;
 return to_jsonb(saved) || jsonb_build_object('amount_minor',saved.amount_minor::text,'replayed',false);
end;
$$;

-- Everything the income page needs: income categories, deposit accounts, recurring incomes and twelve months of receipts.
create function public.income_workspace(p_month date) returns jsonb
language sql stable security invoker set search_path='' as $$
 with bounds as (select (date_trunc('month',p_month)::date - interval '11 months')::timestamp at time zone 'Asia/Seoul' as lo,
  (date_trunc('month',p_month)::date + interval '1 month')::timestamp at time zone 'Asia/Seoul' as hi)
 select jsonb_build_object(
  'categories',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'group',g.name) order by g.sort_order,c.sort_order,c.id)
   from public.categories c join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id
   where c.user_id=(select auth.uid()) and c.transaction_type='income' and c.is_active),'[]'),
  'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.created_at,a.id)
   from public.financial_accounts a where a.user_id=(select auth.uid()) and a.kind='asset' and a.currency='KRW' and a.active
    and not exists (select 1 from public.loans l where l.user_id=a.user_id and l.account_id=a.id)),'[]'),
  'recurring',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'category_id',r.category_id,'account_id',r.account_id,
    'amount_minor',r.amount_minor::text,'day_of_month',r.day_of_month,'starts_on',r.starts_on,'active',r.active,'version',r.version)
    order by r.active desc,r.day_of_month,r.name)
   from public.recurring_incomes r where r.user_id=(select auth.uid())),'[]'),
  'records',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'transaction_id',i.transaction_id,'category_id',i.category_id,
    'account_id',i.account_id,'amount_minor',i.amount_minor::text,'received_at',i.received_at,'payer',i.payer,'memo',i.memo,
    'recurring_id',i.recurring_id,'recurring_month',to_char(i.recurring_month,'YYYY-MM'),'reversed',v.id is not null,'reversal_reason',v.reason)
    order by i.received_at desc,i.id)
   from public.income_records i cross join bounds
   left join public.income_reversals v on v.user_id=i.user_id and v.income_id=i.id
   where i.user_id=(select auth.uid()) and i.received_at>=bounds.lo and i.received_at<bounds.hi),'[]'))
$$;

revoke all on function public.record_income(jsonb),public.reverse_income(jsonb),public.save_recurring_income(jsonb),
 public.income_workspace(date) from public,anon;
grant execute on function public.record_income(jsonb),public.reverse_income(jsonb),public.save_recurring_income(jsonb),
 public.income_workspace(date) to authenticated;

create or replace function public.require_open_ledger_posting() returns trigger
language plpgsql set search_path = '' as $$
declare posting_kind text; draft_status text;
begin
 select kind into posting_kind from public.transactions where user_id=new.user_id and id=new.transaction_id;
 if posting_kind in ('opening_balance','card_payment','own_transfer','purchase_refund','transfer_fee','balance_adjustment','purchase_reversal',
  'loan_repayment','loan_interest','income','income_reversal') then
  if tg_table_name='ledger_entries' then
   perform 1 from public.transactions where user_id=new.user_id and id=new.transaction_id for no key update;
   if not exists (select 1 from public.account_opening_balances where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.account_movements where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.purchase_reversals where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.income_records where user_id=new.user_id and transaction_id=new.transaction_id)
    and not exists (select 1 from public.income_reversals where user_id=new.user_id and transaction_id=new.transaction_id)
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
-- Income receipts and their reversals must match their records exactly.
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
