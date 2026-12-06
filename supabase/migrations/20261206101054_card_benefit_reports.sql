-- Monthly card benefit report.
--  * card_catalog: the user's copy of public card product pages (CardGorilla). Only what the public page shows
--    is kept: name, issuer, credit/check, the benefit summary, the annual fee, whether it is still issued, and
--    benefit rates the app extracted from the summary. It is a guide, never a source of ledger amounts.
--  * card_benefit_candidates: benefit terms the user checked for a catalog card, so it can be compared exactly.
--  * card_benefit_reports: one immutable snapshot per report month, written the first time it is opened.

create table public.card_catalog (
 user_id uuid not null,
 card_id integer not null check (card_id between 1 and 99999999),
 name text not null check (length(name) between 1 and 120),
 issuer text not null default '' check (length(issuer)<=60),
 kind text not null check (kind in ('credit','check','other')),
 summary text not null default '' check (length(summary)<=600),
 annual_fee bigint check (annual_fee between 0 and 100000000),
 available boolean not null,
 lastmod timestamptz,
 benefits jsonb not null default '[]' check (jsonb_typeof(benefits)='array' and jsonb_array_length(benefits)<=20),
 extracted boolean not null default false,
 fetched_at timestamptz not null default now(),
 primary key(user_id,card_id)
);
create table public.card_catalog_state (
 user_id uuid primary key,
 refreshed_at timestamptz,
 total integer not null default 0
);
create table public.card_benefit_candidates (
 user_id uuid not null,
 card_id integer not null,
 terms jsonb not null check (jsonb_typeof(terms)='object' and length(terms::text)<=20000),
 saved_at timestamptz not null default now(),
 primary key(user_id,card_id),
 foreign key(user_id,card_id) references public.card_catalog(user_id,card_id) on delete cascade
);
create table public.card_benefit_reports (
 user_id uuid not null,
 month date not null check (extract(day from month)=1),
 report jsonb not null check (jsonb_typeof(report)='object' and length(report::text)<=60000),
 created_at timestamptz not null default now(),
 primary key(user_id,month)
);
do $$
declare t text;
begin
 foreach t in array array['card_catalog','card_catalog_state','card_benefit_candidates','card_benefit_reports'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant select on public.%I to authenticated',t);
  execute format('create policy %I on public.%I for select to authenticated using (user_id=(select auth.uid()))',t||'_owner',t);
 end loop;
end $$;

-- Saves up to 100 catalog cards. p_complete marks the end of a full refresh pass.
create function public.save_card_catalog(p jsonb,p_complete boolean default false) returns integer
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); item jsonb; b jsonb; saved integer:=0;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p)>100 or p_complete is null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 for item in select value from jsonb_array_elements(p) loop
  if jsonb_typeof(item)<>'object' or jsonb_typeof(item->'card_id')<>'number' or jsonb_typeof(item->'name')<>'string'
   or jsonb_typeof(item->'available')<>'boolean' or jsonb_typeof(coalesce(item->'benefits','[]'))<>'array'
   or coalesce(item->>'kind','') not in ('credit','check','other')
   or (item->'annual_fee' is not null and jsonb_typeof(item->'annual_fee') not in ('string','null'))
   or (jsonb_typeof(item->'annual_fee')='string' and item->>'annual_fee' !~ '^(0|[1-9][0-9]{0,8})$')
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  for b in select value from jsonb_array_elements(coalesce(item->'benefits','[]')) loop
   if jsonb_typeof(b)<>'object' or jsonb_typeof(b->'rate_bps')<>'number' or (b->>'rate_bps') !~ '^[1-9][0-9]{0,3}$'
    or (b->>'rate_bps')::integer>10000 or jsonb_typeof(b->'label')<>'string' or length(b->>'label')>60
    or (b->'category' is not null and jsonb_typeof(b->'category') not in ('string','null'))
    or length(coalesce(b->>'category',''))>60
   then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  end loop;
  insert into public.card_catalog(user_id,card_id,name,issuer,kind,summary,annual_fee,available,lastmod,benefits,extracted,fetched_at)
  values(uid,(item->>'card_id')::integer,btrim(item->>'name'),coalesce(btrim(item->>'issuer'),''),item->>'kind',
   coalesce(item->>'summary',''),nullif(item->>'annual_fee','')::bigint,(item->>'available')::boolean,
   nullif(item->>'lastmod','')::timestamptz,coalesce(item->'benefits','[]'),coalesce((item->>'extracted')::boolean,false),now())
  on conflict(user_id,card_id) do update set name=excluded.name,issuer=excluded.issuer,kind=excluded.kind,summary=excluded.summary,
   annual_fee=excluded.annual_fee,available=excluded.available,lastmod=excluded.lastmod,benefits=excluded.benefits,
   extracted=excluded.extracted,fetched_at=excluded.fetched_at;
  saved:=saved+1;
 end loop;
 if p_complete then
  insert into public.card_catalog_state(user_id,refreshed_at,total)
  values(uid,now(),(select count(*) from public.card_catalog c where c.user_id=uid))
  on conflict(user_id) do update set refreshed_at=excluded.refreshed_at,total=excluded.total;
 end if;
 return saved;
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then
 raise exception 'INVALID_INPUT' using errcode='22023';
end;
$$;

-- Saves (p_terms object) or removes (p_terms null) the checked terms of a catalog card.
-- The app validates the terms with the same rules as owned-card terms before sending them.
create function public.save_card_benefit_candidate(p_card_id integer,p_terms jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_card_id is null or (p_terms is not null and (jsonb_typeof(p_terms)<>'object' or length(p_terms::text)>20000
  or jsonb_typeof(p_terms->'rules')<>'array' or jsonb_typeof(p_terms->'tiers')<>'array')) then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 if p_terms is null then
  delete from public.card_benefit_candidates where user_id=uid and card_id=p_card_id;
  return false;
 end if;
 perform 1 from public.card_catalog c where c.user_id=uid and c.card_id=p_card_id;
 if not found then raise exception 'CATALOG_CARD_NOT_FOUND' using errcode='P0002'; end if;
 insert into public.card_benefit_candidates(user_id,card_id,terms) values(uid,p_card_id,p_terms)
 on conflict(user_id,card_id) do update set terms=excluded.terms,saved_at=now();
 return true;
end;
$$;

-- Stores a month's report once; a second save of the same month returns the first snapshot unchanged.
create function public.save_card_benefit_report(p_month date,p_report jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); stored jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_month is null or extract(day from p_month)<>1 or p_month not between date '2000-01-01' and date '9998-12-01'
  or jsonb_typeof(p_report) is distinct from 'object' or length(p_report::text)>60000 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 insert into public.card_benefit_reports(user_id,month,report) values(uid,p_month,p_report) on conflict do nothing;
 select r.report into stored from public.card_benefit_reports r where r.user_id=uid and r.month=p_month;
 return stored;
end;
$$;

create function public.card_report_workspace() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 return jsonb_build_object(
  'refreshed_at',(select s.refreshed_at from public.card_catalog_state s where s.user_id=uid),
  'catalog',coalesce((select jsonb_agg(jsonb_build_object('card_id',c.card_id,'name',c.name,'issuer',c.issuer,'kind',c.kind,
    'summary',c.summary,'annual_fee',c.annual_fee::text,'available',c.available,'lastmod',c.lastmod,'benefits',c.benefits,
    'extracted',c.extracted) order by c.card_id) from public.card_catalog c where c.user_id=uid),'[]'),
  'candidates',coalesce((select jsonb_agg(jsonb_build_object('card_id',d.card_id,'terms',d.terms,'saved_at',d.saved_at)
    order by d.saved_at) from public.card_benefit_candidates d where d.user_id=uid),'[]'),
  'reports',coalesce((select jsonb_agg(jsonb_build_object('month',to_char(r.month,'YYYY-MM'),'report',r.report) order by r.month desc)
    from public.card_benefit_reports r where r.user_id=uid),'[]'));
end;
$$;

revoke all on function public.save_card_catalog(jsonb,boolean),public.save_card_benefit_candidate(integer,jsonb),
 public.save_card_benefit_report(date,jsonb),public.card_report_workspace() from public,anon;
grant execute on function public.save_card_catalog(jsonb,boolean),public.save_card_benefit_candidate(integer,jsonb),
 public.save_card_benefit_report(date,jsonb),public.card_report_workspace() to authenticated;
