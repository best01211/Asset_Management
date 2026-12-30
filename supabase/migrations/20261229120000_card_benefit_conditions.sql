-- Card terms as the card companies write them. A benefit rule can now name merchants, limit how often a day, month
-- or year it pays, cap one purchase, pay back the change below a unit, set its own prior-spend condition, sit
-- outside the card's combined cap, apply to overseas payments only, or go before other rules. Terms also keep the
-- benefits the estimate leaves out as notes, and hold up to 20 rules. Stored versions keep their meaning.
alter table public.card_benefit_terms add column notes jsonb not null default '[]',
 add constraint card_benefit_terms_notes_check check(jsonb_typeof(notes)='array' and jsonb_array_length(notes)<=30);
alter table public.card_benefit_terms drop constraint card_benefit_terms_rules_check;
alter table public.card_benefit_terms add constraint card_benefit_terms_rules_check
 check(jsonb_typeof(rules)='array' and jsonb_array_length(rules) between 1 and 20);

-- Optional rule fields: absent, null and (for flags) false all read as null.
create function private.benefit_count(p jsonb,p_key text) returns integer
language plpgsql immutable set search_path='' as $$
begin
 if p->p_key is null or jsonb_typeof(p->p_key)='null' then return null; end if;
 if jsonb_typeof(p->p_key)<>'number' or (p->>p_key) !~ '^[1-9][0-9]{0,2}$' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 return (p->>p_key)::integer;
end;
$$;
create function private.benefit_flag(p jsonb,p_key text) returns boolean
language plpgsql immutable set search_path='' as $$
begin
 if p->p_key is null or jsonb_typeof(p->p_key)='null' then return null; end if;
 if jsonb_typeof(p->p_key)<>'boolean' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 return nullif((p->>p_key)::boolean,false);
end;
$$;
create function private.benefit_text(p jsonb,p_key text,p_length integer) returns text
language plpgsql immutable set search_path='' as $$
declare v text;
begin
 if p->p_key is null or jsonb_typeof(p->p_key)='null' then return null; end if;
 v:=btrim(p->>p_key);
 if jsonb_typeof(p->p_key)<>'string' or length(v)>p_length then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 return nullif(v,'');
end;
$$;
create function private.benefit_names(p jsonb,p_count integer,p_length integer) returns jsonb
language plpgsql immutable set search_path='' as $$
declare item jsonb; names jsonb:='[]'; v text;
begin
 if p is null or jsonb_typeof(p)='null' then return names; end if;
 if jsonb_typeof(p)<>'array' or jsonb_array_length(p)>p_count then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 for item in select value from jsonb_array_elements(p) loop
  v:=btrim(item#>>'{}');
  if jsonb_typeof(item)<>'string' or length(v) not between 1 and p_length then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  names:=names||jsonb_build_array(v);
 end loop;
 return names;
end;
$$;
revoke all on function private.benefit_count(jsonb,text),private.benefit_flag(jsonb,text),private.benefit_text(jsonb,text,integer),
 private.benefit_names(jsonb,integer,integer) from public,anon,authenticated;

create or replace function public.save_card_benefit_terms(p jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 card uuid; request uuid; starts date; ends date; source_text text; fee bigint; fee_m smallint;
 excluded uuid[]; rule jsonb; tier jsonb; rules jsonb:='[]'; tiers jsonb:='[]';
 labels text[]:='{}'; label text; previous bigint:=-1; threshold bigint; cap bigint; rate integer;
 flat bigint; unit bigint; own_prior bigint; most bigint; notes jsonb:='[]'; extra jsonb; caps jsonb; item jsonb; no_installment boolean; no_overseas boolean;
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
  or jsonb_typeof(p->'rules') is distinct from 'array' or jsonb_array_length(p->'rules') not between 1 and 20
  or jsonb_typeof(p->'tiers') is distinct from 'array' or jsonb_array_length(p->'tiers') not between 1 and 5
  or (p->'fee_month' is not null and jsonb_typeof(p->'fee_month')<>'null'
   and (jsonb_typeof(p->'fee_month')<>'number' or (p->>'fee_month')::numeric not in (1,2,3,4,5,6,7,8,9,10,11,12)))
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 fee:=private.benefit_amount(p,'annual_fee',true);
 fee_m:=nullif(p->>'fee_month','')::smallint;

 perform pg_advisory_xact_lock(hashtextextended('benefit:'||uid::text||':'||request::text,0));
 perform 1 from public.payment_cards a where a.user_id=uid and a.id=card and a.active for update;
 if not found then raise exception 'BENEFIT_CARD_NOT_FOUND' using errcode='P0002'; end if;
 excluded:=private.benefit_categories(coalesce(p->'excluded','[]'),50);
 notes:=private.benefit_names(p->'notes',30,300);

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
   or jsonb_typeof(rule->'rate_bps') is distinct from 'number' or (rule->>'rate_bps') !~ '^(0|[1-9][0-9]{0,4})$'
   or (rule->>'rate_bps')::integer>10000
   or (rule->'exclude_installment' is not null and jsonb_typeof(rule->'exclude_installment') not in ('boolean','null'))
   or (rule->'exclude_overseas' is not null and jsonb_typeof(rule->'exclude_overseas') not in ('boolean','null'))
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  labels:=labels||label;
  rate:=(rule->>'rate_bps')::integer;
  flat:=private.benefit_amount(rule,'flat',true);
  unit:=private.benefit_amount(rule,'unit',true);
  most:=private.benefit_amount(rule,'max_benefit',true);
  own_prior:=private.benefit_amount(rule,'min_prior',true);
  -- Exactly one way to pay: a rate, a flat amount, or the change below a unit.
  if (rate>0)::integer+(flat is not null)::integer+(unit is not null)::integer<>1 or flat=0 or unit<10 or most=0 then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  -- Only the conditions a rule uses are stored, so rules without them read back as before.
  extra:=jsonb_strip_nulls(jsonb_build_object('unit',unit::text,'max_benefit',most::text,'min_prior',own_prior::text,
   'per_day',private.benefit_count(rule,'per_day'),'per_month',private.benefit_count(rule,'per_month'),'per_year',private.benefit_count(rule,'per_year'),
   'group',private.benefit_text(rule,'group',40),
   'outside_cap',private.benefit_flag(rule,'outside_cap'),'overseas_only',private.benefit_flag(rule,'overseas_only'),'first',private.benefit_flag(rule,'first'),
   'merchants',nullif(private.benefit_names(rule->'merchants',60,60),'[]'),'except',nullif(private.benefit_names(rule->'except',60,60),'[]')));
  caps:=null;
  if rule->'tier_caps' is not null and jsonb_typeof(rule->'tier_caps')<>'null' then
   if jsonb_typeof(rule->'tier_caps')<>'array' or jsonb_array_length(rule->'tier_caps')<>jsonb_array_length(tiers) then
    raise exception 'INVALID_INPUT' using errcode='22023';
   end if;
   caps:='[]';
   for item in select value from jsonb_array_elements(rule->'tier_caps') loop
    caps:=caps||jsonb_build_array(private.benefit_amount(jsonb_build_object('v',item),'v',true)::text);
   end loop;
  end if;
  no_installment:=coalesce((rule->>'exclude_installment')::boolean,false);
  no_overseas:=coalesce((rule->>'exclude_overseas')::boolean,false);
  ids:=private.benefit_categories(coalesce(rule->'category_ids','[]'),20);
  rules:=rules||jsonb_build_array(jsonb_build_object('label',label,'category_ids',to_jsonb(ids),'rate_bps',rate,
   'min_purchase',private.benefit_amount(rule,'min_purchase',false)::text,'cap',private.benefit_amount(rule,'cap',true)::text,
   'flat',flat::text,'tier_caps',caps,'exclude_installment',no_installment,'exclude_overseas',no_overseas)||extra);
 end loop;

 select * into prior from public.card_benefit_terms t where t.user_id=uid and t.request_id=request;
 if found then
  if (prior.card_id,prior.effective_from,prior.effective_until,prior.source,prior.rules,prior.tiers,prior.excluded_category_ids,
      prior.annual_fee_minor,prior.fee_month,prior.notes)
   is distinct from (card,starts,ends,source_text,rules,tiers,excluded,fee,fee_m,notes) then
   raise exception 'CARD_BENEFIT_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return prior.version;
 end if;

 if jsonb_array_length(rules)=1 and jsonb_array_length(rules->0->'category_ids')=1 then
  legacy_category:=(rules#>>'{0,category_ids,0}')::uuid;
 end if;
 select coalesce(max(t.version),0)+1 into next_version
 from public.card_benefit_terms t where t.user_id=uid and t.card_id=card;
 -- The legacy rate column needs 1..10000; flat-only terms keep 1 there and the legacy estimator refuses them.
 insert into public.card_benefit_terms(user_id,card_id,version,request_id,effective_from,effective_until,source,
  category_id,rate_bps,prior_spend_minor,monthly_cap_minor,rules,tiers,excluded_category_ids,annual_fee_minor,fee_month,notes)
 values(uid,card,next_version,request,starts,ends,source_text,legacy_category,
  greatest((select max((r->>'rate_bps')::integer) from jsonb_array_elements(rules) r),1),
  (tiers#>>'{0,min_prior}')::bigint,(tiers#>>'{0,cap}')::bigint,rules,tiers,excluded,fee,fee_m,notes);
 return next_version;
end;
$$;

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
    where t.user_id=uid and t.currency='KRW' and t.kind in ('purchase_credit','purchase_debit','purchase_refund')
     and t.occurred_at>=from_day::timestamp at time zone 'Asia/Seoul' and t.occurred_at<until_day::timestamp at time zone 'Asia/Seoul'
     and not exists(select from public.purchase_reversals r where r.user_id=t.user_id and r.original_purchase_id=t.id)
   ), card_tx as (select * from all_tx where card_id is not null
   ), rows as (
    select x.id as tx,x.card_id,x.day,x.merchant,c.category_id,c.amount_minor as amount,null::uuid as original
    from card_tx x join public.reporting_purchase_categories c on c.user_id=uid and c.transaction_id=x.id where x.kind in ('purchase_credit','purchase_debit')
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

-- The single-rule estimate knows none of these conditions, so it refuses terms that use one.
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
 if not exists (select 1 from public.payment_cards a where a.user_id=uid and a.id=p_card_id and a.active)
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
  or jsonb_array_length(terms.rules->0->'category_ids')>1
  or terms.rules#>>'{0,flat}' is not null or jsonb_typeof(terms.rules#>'{0,tier_caps}')='array'
  or coalesce((terms.rules#>>'{0,exclude_installment}')::boolean,false) or coalesce((terms.rules#>>'{0,exclude_overseas}')::boolean,false)
  or terms.rules->0 ?| array['unit','max_benefit','min_prior','per_day','per_month','per_year','outside_cap','overseas_only','first','merchants','except'] then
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
