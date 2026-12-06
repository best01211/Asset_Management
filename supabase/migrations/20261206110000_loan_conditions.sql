-- Q51 follow-up: loan conditions that the first loan screen could not express.
-- Grace months (interest only), a prepayment fee (rate, sliding to 0 over N months from the start) and
-- scheduled rate changes (variable rates). These are terms used for estimates, not ledger postings, so they
-- can be corrected; every save is versioned and audited.

create table public.loan_conditions (
 user_id uuid not null,
 loan_id uuid not null,
 grace_months integer not null default 0 check (grace_months between 0 and 600),
 prepayment_fee_rate numeric(6,4) not null default 0 check (prepayment_fee_rate between 0 and 10),
 prepayment_fee_months integer not null default 0 check (prepayment_fee_months between 0 and 600),
 rate_changes jsonb not null default '[]' check (jsonb_typeof(rate_changes)='array' and jsonb_array_length(rate_changes)<=120),
 version integer not null default 1 check (version>=1),
 updated_at timestamptz not null default now(),
 primary key(user_id,loan_id),
 check ((prepayment_fee_rate=0)=(prepayment_fee_months=0)),
 foreign key(user_id,loan_id) references public.loans(user_id,id)
);
alter table public.loan_conditions enable row level security;
revoke all on public.loan_conditions from public,anon,authenticated;
grant select on public.loan_conditions to authenticated;
create policy loan_conditions_owner_read on public.loan_conditions for select to authenticated using ((select auth.uid())=user_id);

-- p: loan_id, expected_version (0 when none saved), grace_months, prepayment_fee_rate, prepayment_fee_months,
-- rate_changes [{effective_on: YYYY-MM-DD, annual_rate: "4.25"}] (after the start date, one per day).
create function public.save_loan_conditions(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 loan public.loans%rowtype;
 target uuid;
 expected integer;
 grace integer;
 fee_rate numeric;
 fee_months integer;
 changes jsonb := '[]';
 item jsonb;
 day date;
 rate numeric;
 current public.loan_conditions%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  target := (p->>'loan_id')::uuid;
  expected := case when p->>'expected_version' ~ '^(0|[1-9][0-9]{0,8})$' then (p->>'expected_version')::integer end;
  grace := case when p->>'grace_months' ~ '^(0|[1-9][0-9]{0,2})$' then (p->>'grace_months')::integer end;
  fee_rate := case when p->>'prepayment_fee_rate' ~ '^[0-9]{1,2}(\.[0-9]{1,4})?$' then (p->>'prepayment_fee_rate')::numeric end;
  fee_months := case when p->>'prepayment_fee_months' ~ '^(0|[1-9][0-9]{0,2})$' then (p->>'prepayment_fee_months')::integer end;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if target is null or expected is null or grace is null or fee_rate is null or fee_rate>10 or fee_months is null or fee_months>600
  or (fee_rate=0)<>(fee_months=0) or jsonb_typeof(p->'rate_changes') is distinct from 'array' or jsonb_array_length(p->'rate_changes')>120 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 select * into loan from public.loans l where l.user_id=uid and l.id=target;
 if not found then raise exception 'LOAN_NOT_FOUND' using errcode='P0002'; end if;
 if grace>=loan.term_months then raise exception 'LOAN_GRACE_TOO_LONG' using errcode='22023'; end if;
 for item in select value from jsonb_array_elements(p->'rate_changes') loop
  begin
   day := case when jsonb_typeof(item->'effective_on')='string' then (item->>'effective_on')::date end;
   rate := case when item->>'annual_rate' ~ '^[0-9]{1,3}(\.[0-9]{1,4})?$' then (item->>'annual_rate')::numeric end;
  exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
  end;
  if day is null or rate is null or rate>100 or day<=loan.start_date or day>date '9990-12-31' then
   raise exception 'LOAN_RATE_CHANGE_INVALID' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(changes) c where (c->>'effective_on')::date=day) then
   raise exception 'LOAN_RATE_CHANGE_INVALID' using errcode='22023';
  end if;
  changes := changes || jsonb_build_array(jsonb_build_object('effective_on',day,'annual_rate',rate::text));
 end loop;
 select coalesce(jsonb_agg(c order by (c->>'effective_on')::date),'[]') into changes from jsonb_array_elements(changes) c;

 perform pg_advisory_xact_lock(hashtextextended('loan_conditions:'||uid::text||':'||loan.id::text,0));
 select * into current from public.loan_conditions c where c.user_id=uid and c.loan_id=loan.id;
 if coalesce(current.version,0)<>expected then raise exception 'LOAN_CONDITIONS_VERSION_CONFLICT' using errcode='40001'; end if;
 insert into public.loan_conditions(user_id,loan_id,grace_months,prepayment_fee_rate,prepayment_fee_months,rate_changes)
 values(uid,loan.id,grace,fee_rate,fee_months,changes)
 on conflict(user_id,loan_id) do update set grace_months=excluded.grace_months,prepayment_fee_rate=excluded.prepayment_fee_rate,
  prepayment_fee_months=excluded.prepayment_fee_months,rate_changes=excluded.rate_changes,
  version=public.loan_conditions.version+1,updated_at=statement_timestamp();
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'loan',loan.id,'conditions',jsonb_build_object(
  'before',case when current.loan_id is null then null else jsonb_build_object('grace_months',current.grace_months,
   'prepayment_fee_rate',current.prepayment_fee_rate::text,'prepayment_fee_months',current.prepayment_fee_months,'rate_changes',current.rate_changes) end,
  'after',jsonb_build_object('grace_months',grace,'prepayment_fee_rate',fee_rate::text,'prepayment_fee_months',fee_months,'rate_changes',changes)));
 return jsonb_build_object('loan_id',loan.id,'version',coalesce(current.version,0)+1,'rate_changes',changes);
end;
$$;

-- Same as before, with each loan's conditions (defaults when none were saved).
create or replace function public.asset_workspace() returns jsonb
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
    'balance_minor',(select c.balance::text from public.calculate_account_balance(l.account_id,statement_timestamp()) c),
    'grace_months',coalesce(k.grace_months,0),'prepayment_fee_rate',coalesce(k.prepayment_fee_rate,0)::text,
    'prepayment_fee_months',coalesce(k.prepayment_fee_months,0),'rate_changes',coalesce(k.rate_changes,'[]'),
    'conditions_version',coalesce(k.version,0))
    order by l.start_date,l.name) from public.loans l
    join public.account_opening_balances o on o.user_id=l.user_id and o.account_id=l.account_id
    left join public.loan_conditions k on k.user_id=l.user_id and k.loan_id=l.id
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

revoke all on function public.save_loan_conditions(jsonb),public.asset_workspace() from public,anon;
grant execute on function public.save_loan_conditions(jsonb),public.asset_workspace() to authenticated;
