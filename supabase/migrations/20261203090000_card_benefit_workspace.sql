-- Card benefit workspace: multi-rule terms, prior-spend tiers, exclusions, annual fees and
-- card-company performance references. Estimates stay outside the ledger.
alter table public.card_benefit_terms
 add column rules jsonb,
 add column tiers jsonb,
 add column excluded_category_ids uuid[] not null default '{}',
 add column annual_fee_minor bigint check(annual_fee_minor>=0),
 add column fee_month smallint check(fee_month between 1 and 12);

-- Existing single-rule versions keep their meaning: one rule, one tier sharing the card cap.
update public.card_benefit_terms set
 rules=jsonb_build_array(jsonb_build_object('label','기본 혜택',
  'category_ids',case when category_id is null then '[]'::jsonb else jsonb_build_array(category_id) end,
  'rate_bps',rate_bps,'min_purchase','0','cap',null)),
 tiers=jsonb_build_array(jsonb_build_object('min_prior',prior_spend_minor::text,'cap',monthly_cap_minor::text));
alter table public.card_benefit_terms
 alter column rules set not null, alter column tiers set not null,
 add check(jsonb_typeof(rules)='array' and jsonb_array_length(rules) between 1 and 10),
 add check(jsonb_typeof(tiers)='array' and jsonb_array_length(tiers) between 1 and 5);

create table public.card_benefit_performance (
 user_id uuid not null,
 card_id uuid not null,
 month date not null check(extract(day from month)=1),
 amount_minor bigint not null check(amount_minor>=0),
 source text not null check(length(source) between 1 and 200),
 updated_at timestamptz not null default now(),
 primary key(user_id,card_id,month),
 foreign key(user_id,card_id) references public.financial_accounts(user_id,id)
);
alter table public.card_benefit_performance enable row level security;
revoke all on public.card_benefit_performance from public,anon,authenticated;
grant select on public.card_benefit_performance to authenticated;
create policy card_benefit_performance_owner on public.card_benefit_performance for select to authenticated
 using (user_id=(select auth.uid()));

create function private.benefit_amount(p jsonb,p_key text,p_nullable boolean) returns bigint
language plpgsql immutable set search_path='' as $$
begin
 if p->p_key is null or jsonb_typeof(p->p_key)='null' then
  if p_nullable then return null; end if;
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 if jsonb_typeof(p->p_key)<>'string' or p->>p_key !~ '^(0|[1-9][0-9]{0,14})$' then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 return (p->>p_key)::bigint;
end;
$$;

create function private.benefit_categories(p jsonb,p_limit integer) returns uuid[]
language plpgsql stable set search_path='' as $$
declare ids uuid[];
begin
 if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p)>p_limit
  or exists(select from jsonb_array_elements(p) x where jsonb_typeof(x)<>'string'
   or x#>>'{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select coalesce(array_agg(distinct (x#>>'{}')::uuid),'{}') into ids from jsonb_array_elements(p) x;
 if exists(select from unnest(ids) wanted(cid) where not exists(select from public.categories c
  join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id and a.kind='expense' and a.currency='KRW'
  where c.user_id=auth.uid() and c.id=wanted.cid))
 then raise exception 'BENEFIT_CATEGORY_NOT_FOUND' using errcode='P0002'; end if;
 return ids;
end;
$$;

-- Versions are append-only; a correction is a new version. The legacy columns mirror the
-- first rule and tier so older readers keep a conservative summary.
create function public.save_card_benefit_terms(p jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 card uuid; request uuid; starts date; ends date; source_text text; fee bigint; fee_m smallint;
 excluded uuid[]; rule jsonb; tier jsonb; rules jsonb:='[]'; tiers jsonb:='[]';
 labels text[]:='{}'; label text; previous bigint:=-1; threshold bigint; cap bigint; rate integer;
 prior public.card_benefit_terms%rowtype; next_version integer; legacy_category uuid; ids uuid[];
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  card:=(p->>'card_id')::uuid; request:=(p->>'request_id')::uuid;
  starts:=(p->>'effective_from')::date; ends:=nullif(p->>'effective_until','')::date;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 source_text:=btrim(p->>'source');
 if card is null or request is null or starts is null or starts not between date '1900-01-01' and date '9998-12-31'
  or (ends is not null and ends not between starts and date '9998-12-31')
  or source_text is null or length(source_text) not between 1 and 200
  or jsonb_typeof(p->'rules') is distinct from 'array' or jsonb_array_length(p->'rules') not between 1 and 10
  or jsonb_typeof(p->'tiers') is distinct from 'array' or jsonb_array_length(p->'tiers') not between 1 and 5
  or (p->'fee_month' is not null and jsonb_typeof(p->'fee_month')<>'null'
   and (jsonb_typeof(p->'fee_month')<>'number' or (p->>'fee_month')::numeric not in (1,2,3,4,5,6,7,8,9,10,11,12)))
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 fee:=private.benefit_amount(p,'annual_fee',true);
 fee_m:=nullif(p->>'fee_month','')::smallint;

 perform pg_advisory_xact_lock(hashtextextended('benefit:'||uid::text||':'||request::text,0));
 perform 1 from public.financial_accounts a where a.user_id=uid and a.id=card
  and a.kind='liability' and a.currency='KRW' and a.active for update;
 if not found then raise exception 'BENEFIT_CARD_NOT_FOUND' using errcode='P0002'; end if;
 excluded:=private.benefit_categories(coalesce(p->'excluded','[]'),50);

 for tier in select value from jsonb_array_elements(p->'tiers') loop
  if jsonb_typeof(tier)<>'object' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  threshold:=private.benefit_amount(tier,'min_prior',false);
  cap:=private.benefit_amount(tier,'cap',true);
  if threshold<=previous then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  previous:=threshold;
  tiers:=tiers||jsonb_build_array(jsonb_build_object('min_prior',threshold::text,'cap',cap::text));
 end loop;
 for rule in select value from jsonb_array_elements(p->'rules') loop
  label:=btrim(rule->>'label');
  if jsonb_typeof(rule)<>'object' or label is null or length(label) not between 1 and 40 or label=any(labels)
   or jsonb_typeof(rule->'rate_bps') is distinct from 'number' or (rule->>'rate_bps') !~ '^[1-9][0-9]{0,4}$'
   or (rule->>'rate_bps')::integer>10000
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  labels:=labels||label;
  rate:=(rule->>'rate_bps')::integer;
  ids:=private.benefit_categories(coalesce(rule->'category_ids','[]'),20);
  rules:=rules||jsonb_build_array(jsonb_build_object('label',label,'category_ids',to_jsonb(ids),'rate_bps',rate,
   'min_purchase',private.benefit_amount(rule,'min_purchase',false)::text,'cap',private.benefit_amount(rule,'cap',true)::text));
 end loop;

 select * into prior from public.card_benefit_terms t where t.user_id=uid and t.request_id=request;
 if found then
  if (prior.card_id,prior.effective_from,prior.effective_until,prior.source,prior.rules,prior.tiers,prior.excluded_category_ids,
      prior.annual_fee_minor,prior.fee_month)
   is distinct from (card,starts,ends,source_text,rules,tiers,excluded,fee,fee_m) then
   raise exception 'CARD_BENEFIT_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return prior.version;
 end if;

 if jsonb_array_length(rules)=1 and jsonb_array_length(rules->0->'category_ids')=1 then
  legacy_category:=(rules#>>'{0,category_ids,0}')::uuid;
 end if;
 select coalesce(max(t.version),0)+1 into next_version
 from public.card_benefit_terms t where t.user_id=uid and t.card_id=card;
 insert into public.card_benefit_terms(user_id,card_id,version,request_id,effective_from,effective_until,source,
  category_id,rate_bps,prior_spend_minor,monthly_cap_minor,rules,tiers,excluded_category_ids,annual_fee_minor,fee_month)
 values(uid,card,next_version,request,starts,ends,source_text,legacy_category,
  (select max((r->>'rate_bps')::integer) from jsonb_array_elements(rules) r),
  (tiers#>>'{0,min_prior}')::bigint,(tiers#>>'{0,cap}')::bigint,rules,tiers,excluded,fee,fee_m);
 return next_version;
end;
$$;

-- Legacy single-rule registrations keep filling the new columns.
create function private.complete_legacy_benefit_terms() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.rules is null then
  new.rules:=jsonb_build_array(jsonb_build_object('label','기본 혜택',
   'category_ids',case when new.category_id is null then '[]'::jsonb else jsonb_build_array(new.category_id) end,
   'rate_bps',new.rate_bps,'min_purchase','0','cap',null));
 end if;
 if new.tiers is null then
  new.tiers:=jsonb_build_array(jsonb_build_object('min_prior',new.prior_spend_minor::text,'cap',new.monthly_cap_minor::text));
 end if;
 return new;
end;
$$;
create trigger card_benefit_terms_complete_legacy before insert on public.card_benefit_terms
 for each row execute function private.complete_legacy_benefit_terms();

-- The single-purchase estimator only understands single-rule terms.
create or replace function public.estimate_card_benefit(
 p_card_id uuid,p_purchase_date date,p_category_id uuid,p_eligible_amount_minor text,
 p_prior_eligible_minor text,p_used_benefit_minor text
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
 uid uuid := auth.uid();
 terms public.card_benefit_terms%rowtype;
 eligibility text := 'eligible';
 available bigint;
 predicted bigint := 0;
 eligible_amount bigint;
 prior_eligible bigint;
 used_benefit bigint;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_card_id is null or p_purchase_date is null or p_purchase_date not between date '1900-01-01' and date '9998-12-31'
  or p_eligible_amount_minor is null or p_eligible_amount_minor !~ '^(0|[1-9][0-9]{0,18})$'
  or p_prior_eligible_minor is null or p_prior_eligible_minor !~ '^(0|[1-9][0-9]{0,18})$'
  or p_used_benefit_minor is null or p_used_benefit_minor !~ '^(0|[1-9][0-9]{0,18})$' then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 eligible_amount := p_eligible_amount_minor::bigint;
 prior_eligible := p_prior_eligible_minor::bigint;
 used_benefit := p_used_benefit_minor::bigint;
 if not exists (select 1 from public.financial_accounts a where a.user_id=uid and a.id=p_card_id
  and a.kind='liability' and a.currency='KRW' and a.active)
 then raise exception 'BENEFIT_CARD_NOT_FOUND' using errcode='P0002'; end if;
 if p_category_id is not null and not exists (
  select 1 from public.categories c where c.user_id=uid and c.id=p_category_id
 ) then raise exception 'BENEFIT_CATEGORY_NOT_FOUND' using errcode='P0002'; end if;

 select * into terms from public.card_benefit_terms t where t.user_id=uid and t.card_id=p_card_id
  and t.effective_from<=p_purchase_date order by t.effective_from desc,t.version desc limit 1;
 if not found or p_purchase_date>terms.effective_until then
  raise exception 'BENEFIT_TERMS_NOT_FOUND' using errcode='P0002';
 end if;
 if jsonb_array_length(terms.rules)<>1 or jsonb_array_length(terms.tiers)<>1 or cardinality(terms.excluded_category_ids)>0
  or terms.rules#>>'{0,min_purchase}'<>'0' or terms.rules#>>'{0,cap}' is not null
  or jsonb_array_length(terms.rules->0->'category_ids')>1 then
  raise exception 'BENEFIT_TERMS_REQUIRE_WORKSPACE' using errcode='22023';
 end if;
 if terms.monthly_cap_minor is not null then available := greatest(terms.monthly_cap_minor-used_benefit,0); end if;
 if prior_eligible<terms.prior_spend_minor then
  eligibility := 'prior_spend';
 elsif terms.category_id is not null and terms.category_id is distinct from p_category_id then
  eligibility := 'category';
 elsif available=0 then
  eligibility := 'cap';
 else
  predicted := floor(eligible_amount::numeric*terms.rate_bps/10000)::bigint;
  if available is not null then predicted := least(predicted,available); end if;
 end if;
 return jsonb_build_object(
  'estimated_minor',predicted::text,'remaining_cap_minor',available::text,'eligibility',eligibility,
  'terms_version',terms.version,'effective_from',terms.effective_from,'effective_until',terms.effective_until,
  'source',terms.source,'rate_bps',terms.rate_bps);
end;
$$;

-- Card-company performance is a reference value, not a ledger amount; changes are audited.
create function public.save_card_benefit_performance(p_card_id uuid,p_month date,p_amount_minor text,p_source text)
returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); old public.card_benefit_performance%rowtype; source_text text:=btrim(p_source);
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_card_id is null or p_month is null or p_month not between date '1900-01-01' and date '9998-12-01'
  or extract(day from p_month)<>1
  or (p_amount_minor is not null and (p_amount_minor !~ '^(0|[1-9][0-9]{0,14})$'
   or source_text is null or length(source_text) not between 1 and 200))
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.financial_accounts a where a.user_id=uid and a.id=p_card_id and a.kind='liability' and a.currency='KRW';
 if not found then raise exception 'BENEFIT_CARD_NOT_FOUND' using errcode='P0002'; end if;
 select * into old from public.card_benefit_performance where user_id=uid and card_id=p_card_id and month=p_month for update;
 if p_amount_minor is null then
  delete from public.card_benefit_performance where user_id=uid and card_id=p_card_id and month=p_month;
 else
  insert into public.card_benefit_performance(user_id,card_id,month,amount_minor,source)
  values(uid,p_card_id,p_month,p_amount_minor::bigint,source_text)
  on conflict(user_id,card_id,month) do update set amount_minor=excluded.amount_minor,source=excluded.source,updated_at=now();
 end if;
 if old.card_id is not null or p_amount_minor is not null then
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(uid,'card_benefit_performance',p_card_id,case when p_amount_minor is null then 'delete' else 'save' end,
   jsonb_build_object('month',to_char(p_month,'YYYY-MM'),'previous',case when old.card_id is null then null else to_jsonb(old)-'user_id' end,
    'amount_minor',p_amount_minor,'source',source_text));
 end if;
end;
$$;

-- Read model for the workspace. Card lines use the same reporting categories, refund
-- allocations and reversal exclusions as the monthly ledger summary.
create function private.card_benefit_workspace(p_month date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid(); from_day date; until_day date;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_month is null or p_month not between date '1901-01-01' and date '9998-11-01' or extract(day from p_month)<>1
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 from_day:=(p_month-interval '13 months')::date;
 until_day:=(p_month+interval '1 month')::date;
 return jsonb_build_object(
  'cards',(select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.name,a.id),'[]')
   from public.financial_accounts a where a.user_id=uid and a.kind='liability' and a.currency='KRW' and a.active),
  'categories',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by g.sort_order,c.sort_order,c.name),'[]')
   from public.categories c join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id
   where c.user_id=uid and c.transaction_type='expense' and c.is_active),
  'terms',(select coalesce(jsonb_agg(jsonb_build_object('card_id',t.card_id,'version',t.version,'effective_from',t.effective_from,
    'effective_until',t.effective_until,'source',t.source,'annual_fee',t.annual_fee_minor::text,'fee_month',t.fee_month,
    'excluded',to_jsonb(t.excluded_category_ids),'tiers',t.tiers,'rules',t.rules,'created_at',t.created_at)
    order by t.card_id,t.version),'[]') from public.card_benefit_terms t where t.user_id=uid),
  'lines',(with card_tx as (
    select t.id,t.kind,t.merchant,t.amount_minor,(t.occurred_at at time zone 'Asia/Seoul')::date as day,e.account_id as card_id
    from public.transactions t join public.ledger_entries e on e.user_id=t.user_id and e.transaction_id=t.id
    join public.financial_accounts a on a.user_id=e.user_id and a.id=e.account_id and a.kind='liability' and a.currency='KRW'
    where t.user_id=uid and t.currency='KRW' and t.kind in ('purchase_credit','purchase_refund')
     and t.occurred_at>=from_day::timestamp at time zone 'Asia/Seoul' and t.occurred_at<until_day::timestamp at time zone 'Asia/Seoul'
     and not exists(select from public.purchase_reversals r where r.user_id=t.user_id and r.original_purchase_id=t.id)
   ), rows as (
    select x.id as tx,x.card_id,x.day,x.merchant,c.category_id,c.amount_minor as amount,null::uuid as original
    from card_tx x join public.reporting_purchase_categories c on c.user_id=uid and c.transaction_id=x.id where x.kind='purchase_credit'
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
     'amount',amount::text,'original',original) order by day,tx),'[]') from rows),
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
create function public.card_benefit_workspace(p_month date) returns jsonb
language sql stable set search_path='' as $$ select private.card_benefit_workspace(p_month) $$;

revoke all on function private.benefit_amount(jsonb,text,boolean),private.benefit_categories(jsonb,integer),
 private.complete_legacy_benefit_terms(),private.card_benefit_workspace(date),public.card_benefit_workspace(date),
 public.save_card_benefit_terms(jsonb),public.save_card_benefit_performance(uuid,date,text,text) from public,anon,authenticated;
grant execute on function private.benefit_amount(jsonb,text,boolean),private.benefit_categories(jsonb,integer),
 private.card_benefit_workspace(date),public.card_benefit_workspace(date),
 public.save_card_benefit_terms(jsonb),public.save_card_benefit_performance(uuid,date,text,text) to authenticated;
