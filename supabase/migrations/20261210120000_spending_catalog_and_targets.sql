-- Spending catalog agreed with the owner on 2026-12-10: 12 expense groups with their minor categories, a target
-- ("who the money was for") on each spending transaction, display names for confirmed transactions, and monthly
-- budgets set per group. Confirmed ledger rows never change: a past transaction is reported under another category
-- through transaction_category_overrides, the same way a single transaction is moved on the web.

-- 1. Targets: one per spending transaction. A transaction without a row belongs to the default target ('나').
create table public.spending_targets (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 name text not null check(name=trim(name) and length(name) between 1 and 24),
 sort_order integer not null check(sort_order between 0 and 1000000),
 is_default boolean not null default false,
 created_at timestamptz not null default now(),
 unique(user_id,id)
);
create unique index spending_targets_name on public.spending_targets(user_id,lower(name));
create unique index spending_targets_default on public.spending_targets(user_id) where is_default;
alter table public.spending_targets enable row level security;
revoke all on public.spending_targets from public,anon,authenticated;
grant select on public.spending_targets to authenticated;
create policy spending_targets_owner_read on public.spending_targets
 for select to authenticated using(user_id=(select auth.uid()));

create table public.transaction_targets (
 user_id uuid not null,
 transaction_id uuid not null,
 target_id uuid not null,
 updated_at timestamptz not null default now(),
 primary key(user_id,transaction_id),
 foreign key(user_id,transaction_id) references public.transactions(user_id,id),
 foreign key(user_id,target_id) references public.spending_targets(user_id,id) on delete cascade
);
create index transaction_targets_by_target on public.transaction_targets(user_id,target_id);
alter table public.transaction_targets enable row level security;
revoke all on public.transaction_targets from public,anon,authenticated;
grant select on public.transaction_targets to authenticated;
create policy transaction_targets_owner_read on public.transaction_targets
 for select to authenticated using(user_id=(select auth.uid()));

-- A payment waiting for review keeps its target here until it is confirmed.
create table public.pending_transaction_targets (
 user_id uuid not null,
 pending_id uuid not null,
 target_id uuid not null,
 updated_at timestamptz not null default now(),
 primary key(user_id,pending_id),
 foreign key(user_id,pending_id) references public.pending_transactions(user_id,id),
 foreign key(user_id,target_id) references public.spending_targets(user_id,id) on delete cascade
);
alter table public.pending_transaction_targets enable row level security;
revoke all on public.pending_transaction_targets from public,anon,authenticated;
grant select on public.pending_transaction_targets to authenticated;
create policy pending_transaction_targets_owner_read on public.pending_transaction_targets
 for select to authenticated using(user_id=(select auth.uid()));

create function private.ensure_spending_targets(p_user uuid) returns void
language sql security definer set search_path='' as $$
 insert into public.spending_targets(user_id,name,sort_order,is_default)
 select p_user,v.name,v.rank,v.rank=10
 from (values ('나',10),('연인',20),('가족',30),('친구',40),('동료',50),('기타',60)) v(name,rank)
 where not exists(select 1 from public.spending_targets t where t.user_id=p_user)
$$;
revoke all on function private.ensure_spending_targets(uuid) from public,anon,authenticated;

create function private.initialize_my_spending_targets() returns void
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 perform pg_advisory_xact_lock(hashtextextended('spending-targets:'||uid::text,0));
 perform private.ensure_spending_targets(uid);
end;
$$;
create function public.initialize_spending_targets() returns void
language sql set search_path='' as $$ select private.initialize_my_spending_targets() $$;

create function private.save_spending_target(p_id uuid,p_name text,p_sort integer) returns uuid
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 result uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_name is null or length(trim(p_name)) not between 1 and 24 or p_sort is null or p_sort not between 0 and 1000000
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('spending-targets:'||uid::text,0));
 perform private.ensure_spending_targets(uid);
 if exists(select 1 from public.spending_targets where user_id=uid and lower(name)=lower(trim(p_name)) and id is distinct from p_id)
  then raise exception 'TARGET_NAME_EXISTS' using errcode='23505'; end if;
 if p_id is null then
  if (select count(*) from public.spending_targets where user_id=uid)>=30
   then raise exception 'TARGET_LIMIT' using errcode='22023'; end if;
  insert into public.spending_targets(user_id,name,sort_order) values(uid,trim(p_name),p_sort) returning id into result;
 else
  update public.spending_targets set name=trim(p_name),sort_order=p_sort where user_id=uid and id=p_id returning id into result;
  if result is null then raise exception 'TARGET_NOT_FOUND' using errcode='P0002'; end if;
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'spending_target',result,'spending_target_saved',jsonb_build_object('name',trim(p_name),'sort_order',p_sort));
 return result;
end;
$$;
create function public.save_spending_target(p_id uuid,p_name text,p_sort integer) returns uuid
language sql set search_path='' as $$ select private.save_spending_target(p_id,p_name,p_sort) $$;

-- Deleting a target returns its transactions to the default target.
create function private.delete_spending_target(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 target public.spending_targets%rowtype;
 moved integer;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('spending-targets:'||uid::text,0));
 select * into target from public.spending_targets where user_id=uid and id=p_id for update;
 if not found then raise exception 'TARGET_NOT_FOUND' using errcode='P0002'; end if;
 if target.is_default then raise exception 'TARGET_PROTECTED' using errcode='22023'; end if;
 select count(*) into moved from public.transaction_targets where user_id=uid and target_id=p_id;
 delete from public.spending_targets where user_id=uid and id=p_id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'spending_target',p_id,'spending_target_deleted',jsonb_build_object('name',target.name,'transactions',moved));
end;
$$;
create function public.delete_spending_target(p_id uuid) returns void
language sql set search_path='' as $$ select private.delete_spending_target(p_id) $$;

create function private.target_or_default(p_user uuid,p_target uuid) returns public.spending_targets
language plpgsql security definer set search_path='' as $$
declare target public.spending_targets%rowtype;
begin
 perform private.ensure_spending_targets(p_user);
 select * into target from public.spending_targets where user_id=p_user
  and (id=p_target or (p_target is null and is_default)) for share;
 if not found then raise exception 'TARGET_NOT_FOUND' using errcode='P0002'; end if;
 return target;
end;
$$;
revoke all on function private.target_or_default(uuid,uuid) from public,anon,authenticated;

-- A null target, or the default one, clears the choice.
create function private.set_transaction_target(p_id uuid,p_target uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 target public.spending_targets%rowtype;
 previous uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.transactions where user_id=uid and id=p_id
  and kind in ('purchase_cash','purchase_debit','purchase_credit','transfer_fee','loan_interest') for update;
 if not found then raise exception 'TRANSACTION_NOT_FOUND' using errcode='P0002'; end if;
 target:=private.target_or_default(uid,p_target);
 select target_id into previous from public.transaction_targets where user_id=uid and transaction_id=p_id;
 if target.is_default then
  if previous is null then return target.id; end if;
  delete from public.transaction_targets where user_id=uid and transaction_id=p_id;
 else
  if previous=target.id then return target.id; end if;
  insert into public.transaction_targets(user_id,transaction_id,target_id) values(uid,p_id,target.id)
  on conflict(user_id,transaction_id) do update set target_id=excluded.target_id,updated_at=now();
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'transaction',p_id,'transaction_target_changed',jsonb_build_object('from_target_id',previous,'to_target_id',target.id));
 return target.id;
end;
$$;
create function public.set_transaction_target(p_id uuid,p_target uuid) returns uuid
language sql set search_path='' as $$ select private.set_transaction_target(p_id,p_target) $$;

create function private.set_pending_target(p_id uuid,p_target uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 target public.spending_targets%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.pending_transactions where user_id=uid and id=p_id
  and status in ('pending_review','duplicate_suspected') for update;
 if not found then raise exception 'PENDING_NOT_FOUND' using errcode='P0002'; end if;
 target:=private.target_or_default(uid,p_target);
 if target.is_default then
  delete from public.pending_transaction_targets where user_id=uid and pending_id=p_id;
 else
  insert into public.pending_transaction_targets(user_id,pending_id,target_id) values(uid,p_id,target.id)
  on conflict(user_id,pending_id) do update set target_id=excluded.target_id,updated_at=now();
 end if;
 return target.id;
end;
$$;
create function public.set_pending_target(p_id uuid,p_target uuid) returns uuid
language sql set search_path='' as $$ select private.set_pending_target(p_id,p_target) $$;

-- Every way of confirming a payment inserts its transaction with the payment as source.
create function private.carry_pending_target() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.transaction_targets(user_id,transaction_id,target_id)
 select new.user_id,new.id,p.target_id from public.pending_transaction_targets p
 where p.user_id=new.user_id and p.pending_id=new.source_pending_id
 on conflict(user_id,transaction_id) do nothing;
 return new;
end;
$$;
revoke all on function private.carry_pending_target() from public,anon,authenticated;
create trigger transaction_target_from_pending after insert on public.transactions
 for each row when (new.source_pending_id is not null) execute function private.carry_pending_target();

-- Net KRW spending per target over [p_from,p_until): purchases and transfer fees, less refunds, which count
-- against the target of the purchase they return. Reversed purchases are left out, as in the ledger summary.
create function public.summarize_spending_by_target(p_from date,p_until date) returns jsonb
language plpgsql stable set search_path='' as $$
declare
 uid uuid:=auth.uid();
 result jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_from is null or p_until is null or p_from>=p_until or p_from<date '1900-01-01' or p_until>date '9999-01-01'
  or p_until-p_from>3700 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 with activity as materialized (
  select t.id,t.kind,t.amount_minor,
   exists(select 1 from public.purchase_reversals r where r.user_id=uid and r.original_purchase_id=t.id) as reversed
  from public.transactions t where t.user_id=uid and t.currency='KRW'
   and t.kind in ('purchase_credit','purchase_debit','purchase_cash','purchase_refund','transfer_fee')
   and t.occurred_at>=p_from::timestamp at time zone 'Asia/Seoul' and t.occurred_at<p_until::timestamp at time zone 'Asia/Seoul'
 ), items as (
  select a.id as owner_id,a.amount_minor as amount,1 as purchases from activity a
   where a.kind in ('purchase_credit','purchase_debit','purchase_cash') and not a.reversed
  union all
  select coalesce(m.original_purchase_id,a.id),-a.amount_minor,0 from activity a
   left join public.account_movements m on m.user_id=uid and m.transaction_id=a.id where a.kind='purchase_refund'
  union all
  select a.id,a.amount_minor,0 from activity a where a.kind='transfer_fee'
 ), totals as (
  select tt.target_id,sum(i.amount)::bigint as amount,sum(i.purchases)::integer as purchases
  from items i left join public.transaction_targets tt on tt.user_id=uid and tt.transaction_id=i.owner_id
  group by tt.target_id
 )
 select jsonb_build_object('from',p_from,'until',p_until,
  'total_minor',coalesce((select sum(amount) from totals),0)::text,
  'targets',coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'sort_order',s.sort_order,'is_default',s.is_default,
   'amount_minor',coalesce(x.amount,0)::text,'count',coalesce(x.purchases,0)) order by s.sort_order,s.name,s.id),'[]'::jsonb))
 into result from public.spending_targets s
 left join totals x on x.target_id=s.id or (s.is_default and x.target_id is null)
 where s.user_id=uid;
 return coalesce(result,jsonb_build_object('from',p_from,'until',p_until,'total_minor','0','targets','[]'::jsonb));
end;
$$;

revoke all on function private.initialize_my_spending_targets(),public.initialize_spending_targets(),
 private.save_spending_target(uuid,text,integer),public.save_spending_target(uuid,text,integer),
 private.delete_spending_target(uuid),public.delete_spending_target(uuid),
 private.set_transaction_target(uuid,uuid),public.set_transaction_target(uuid,uuid),
 private.set_pending_target(uuid,uuid),public.set_pending_target(uuid,uuid),
 public.summarize_spending_by_target(date,date) from public,anon,authenticated;
grant execute on function private.initialize_my_spending_targets(),public.initialize_spending_targets(),
 private.save_spending_target(uuid,text,integer),public.save_spending_target(uuid,text,integer),
 private.delete_spending_target(uuid),public.delete_spending_target(uuid),
 private.set_transaction_target(uuid,uuid),public.set_transaction_target(uuid,uuid),
 private.set_pending_target(uuid,uuid),public.set_pending_target(uuid,uuid),
 public.summarize_spending_by_target(date,date) to authenticated;

-- 2. Display names: what a confirmed transaction is called on screen. The ledger keeps the merchant it was posted with.
create table public.transaction_merchant_overrides (
 user_id uuid not null,
 transaction_id uuid not null,
 merchant text not null check(merchant=trim(merchant) and length(merchant) between 1 and 200),
 updated_at timestamptz not null default now(),
 primary key(user_id,transaction_id),
 foreign key(user_id,transaction_id) references public.transactions(user_id,id)
);
alter table public.transaction_merchant_overrides enable row level security;
revoke all on public.transaction_merchant_overrides from public,anon,authenticated;
grant select on public.transaction_merchant_overrides to authenticated;
create policy transaction_merchant_overrides_owner_read on public.transaction_merchant_overrides
 for select to authenticated using(user_id=(select auth.uid()));

-- An empty name, or the posted one, brings the posted name back.
create function private.rename_transaction_merchant(p_id uuid,p_name text) returns text
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 posted text;
 previous text;
 requested text:=nullif(trim(p_name),'');
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null or length(requested)>200 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select merchant into posted from public.transactions where user_id=uid and id=p_id for update;
 if not found then raise exception 'TRANSACTION_NOT_FOUND' using errcode='P0002'; end if;
 select merchant into previous from public.transaction_merchant_overrides where user_id=uid and transaction_id=p_id;
 if requested is null or requested=posted then requested:=null; end if;
 if requested is not distinct from previous then return coalesce(requested,posted); end if;
 if requested is null then
  delete from public.transaction_merchant_overrides where user_id=uid and transaction_id=p_id;
 else
  insert into public.transaction_merchant_overrides(user_id,transaction_id,merchant) values(uid,p_id,requested)
  on conflict(user_id,transaction_id) do update set merchant=excluded.merchant,updated_at=now();
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'transaction',p_id,'transaction_merchant_renamed',
  jsonb_build_object('from',coalesce(previous,posted),'to',coalesce(requested,posted)));
 return coalesce(requested,posted);
end;
$$;
create function public.rename_transaction_merchant(p_id uuid,p_name text) returns text
language sql set search_path='' as $$ select private.rename_transaction_merchant(p_id,p_name) $$;
revoke all on function private.rename_transaction_merchant(uuid,text),public.rename_transaction_merchant(uuid,text)
 from public,anon,authenticated;
grant execute on function private.rename_transaction_merchant(uuid,text),public.rename_transaction_merchant(uuid,text) to authenticated;

-- 3. Budgets move from minor categories to groups. Both keys live side by side while existing budgets are moved.
alter table public.monthly_budgets
 add column group_id uuid,
 add column group_type text generated always as ('expense'::text) stored,
 add constraint monthly_budget_group_fk foreign key(user_id,group_id,group_type)
  references public.category_groups(user_id,id,transaction_type);
do $$
declare constraint_name text;
begin
 select conname into constraint_name from pg_constraint where conrelid='public.monthly_budgets'::regclass and contype='u';
 execute format('alter table public.monthly_budgets drop constraint %I',constraint_name);
end;
$$;
alter table public.monthly_budgets add constraint monthly_budget_moving_key unique nulls not distinct(user_id,budget_month,category_id,group_id);

-- 4. The catalog itself, for an owner whose catalog is the one organized on 2026-12-09 (it has the '관계' group).
create function private.reorganize_spending_catalog_v2(p_user uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
 item record;
 date_id uuid;
 food_id uuid;
 other_id uuid;
 created uuid;
 account uuid;
 missing text;
begin
 if not exists(select 1 from public.category_groups where user_id=p_user and system_key='ledger_relations' and transaction_type='expense')
 then return; end if;
 perform pg_advisory_xact_lock(hashtextextended('category-catalog:'||p_user::text,0));
 perform private.ensure_spending_targets(p_user);
 drop table if exists v2_groups,v2_final,v2_plan,v2_date,v2_cats,v2_effective;

 create temporary table v2_groups(key text primary key,name text not null,rank integer not null);
 insert into v2_groups values ('food','식비',10),('housing','고정비',20),('transport','교통',30),('shopping','쇼핑·꾸밈',40),
  ('ledger_living','생활',50),('leisure','여가',60),('travel','여행',70),('education','자기개발',80),('health','의료·건강',90),
  ('gifts','선물·경조',100),('fees','금융·세금',110),('other','기타',120);
 create temporary table v2_final(grp text,name text,rank integer,primary key(grp,name));
 insert into v2_final values
  ('food','외식',10),('food','카페·간식',20),('food','배달',30),('food','술',40),('food','장보기',50),
  ('housing','월세·관리비',10),('housing','공과금',20),('housing','통신비',30),('housing','구독',40),('housing','보험료',50),
  ('transport','대중교통',10),('transport','택시',20),('transport','자동차·주유',30),('transport','주차',40),('transport','공유 이동수단',50),
  ('shopping','의류',10),('shopping','잡화',20),('shopping','미용',30),('shopping','전자기기',40),
  ('ledger_living','생필품',10),('ledger_living','주방·욕실',20),('ledger_living','가구·가전',30),
  ('leisure','문화생활',10),('leisure','운동',20),('leisure','모임',30),
  ('travel','숙박',10),('travel','교통',20),('travel','식비',30),('travel','활동',40),('travel','쇼핑',50),
  ('education','자격증',10),('education','강의',20),('education','도서·학습',30),
  ('health','병원',10),('health','약국',20),('health','건강검진',30),('health','영양제·건강용품',40),
  ('gifts','선물',10),('gifts','경조사',20),('gifts','기념일',30),('gifts','가족 지원',40),('gifts','명절',50),
  ('fees','대출이자',10),('fees','세금',20),('fees','수수료',30),
  ('other','미분류',10),('other','기타 지출',20);
 -- Where each category of the 2026-12-09 catalog goes. '데이트' is split by merchant below.
 create temporary table v2_plan(from_group text,from_name text,grp text,name text,primary key(from_group,from_name));
 insert into v2_plan values
  ('food','외식','food','외식'),('food','카페·간식','food','카페·간식'),('food','카페·음료','food','카페·간식'),
  ('food','배달','food','배달'),('food','술','food','술'),('food','장보기','food','장보기'),
  ('ledger_relations','선물','gifts','선물'),('ledger_relations','모임','leisure','모임'),
  ('ledger_relations','가족','gifts','가족 지원'),('ledger_relations','경조사','gifts','경조사'),
  ('leisure','문화생활','leisure','문화생활'),('leisure','영화·공연','leisure','문화생활'),('leisure','게임·취미','leisure','문화생활'),
  ('leisure','게임','leisure','문화생활'),('leisure','취미 용품','leisure','문화생활'),('leisure','기타 여가비','leisure','문화생활'),
  ('leisure','운동','leisure','운동'),('leisure','OTT','housing','구독'),('leisure','여행','travel','활동'),
  ('housing','통신비','housing','통신비'),('housing','구독','housing','구독'),('housing','보험료','housing','보험료'),
  ('housing','관리비','housing','월세·관리비'),('housing','기타 주거비','housing','월세·관리비'),
  ('transport','대중교통','transport','대중교통'),('transport','택시','transport','택시'),('transport','자동차','transport','자동차·주유'),
  ('transport','주차비','transport','주차'),('transport','공유 이동수단','transport','공유 이동수단'),
  ('transport','기타 교통비','transport','자동차·주유'),
  ('shopping','미용','shopping','미용'),('shopping','의류','shopping','의류'),('shopping','잡화','shopping','잡화'),
  ('shopping','전자기기','shopping','전자기기'),('shopping','생필품','ledger_living','생필품'),('shopping','기타 쇼핑','shopping','잡화'),
  ('ledger_living','생필품','ledger_living','생필품'),('ledger_living','주방/욕실','ledger_living','주방·욕실'),
  ('ledger_living','가구·가전','ledger_living','가구·가전'),('ledger_living','기타','ledger_living','생필품'),
  ('education','자격증','education','자격증'),('education','강의','education','강의'),('education','도서','education','도서·학습'),
  ('education','학습 용품','education','도서·학습'),('education','기타 교육비','education','강의'),
  ('health','병원','health','병원'),('health','약국','health','약국'),('health','건강검진','health','건강검진'),
  ('health','영양제·건강용품','health','영양제·건강용품'),('health','건강용품','health','영양제·건강용품'),
  ('health','기타 의료비','health','병원'),
  ('fees','대출이자','fees','대출이자'),('fees','세금','fees','세금'),('fees','금융 관련 세금','fees','세금'),
  ('fees','수수료','fees','수수료'),('fees','기타 금융비용','fees','수수료'),
  ('travel','숙박','travel','숙박'),('travel','여행 교통','travel','교통'),('travel','여행 활동','travel','활동'),
  ('travel','기타 여행비','travel','활동'),('travel','여행 식비','travel','식비'),('travel','여행 쇼핑','travel','쇼핑'),
  ('gifts','선물','gifts','선물'),('gifts','기념일','gifts','기념일'),('gifts','가족 지원','gifts','가족 지원'),
  ('gifts','부의금','gifts','경조사'),('gifts','기타 경조비','gifts','경조사'),
  ('ledger_events','명절','gifts','명절'),('ledger_events','웨딩','gifts','경조사'),
  ('other','미분류','other','미분류'),('other','기타 지출','other','기타 지출');
 create temporary table v2_date(merchant text primary key,grp text not null,name text not null);
 insert into v2_date values
  ('민속촌 저녁 식사','food','외식'),
  ('탕화쿵푸마라탕','food','외식'),
  ('피탕김탕','food','외식'),
  ('죽전 휴게소','food','외식'),
  ('스시이안앤','food','외식'),
  ('무한양꼬치','food','외식'),
  ('애슐리','food','외식'),
  ('코엑스 점심','food','외식'),
  ('도곡 스시','food','외식'),
  ('강민주의 들밥','food','외식'),
  ('꽃돼지 무한리필 삼겹살','food','외식'),
  ('지호한방삼계탕','food','외식'),
  ('니뽕내뽕','food','외식'),
  ('할매집','food','외식'),
  ('톤쇼유','food','외식'),
  ('마라탕 집','food','외식'),
  ('스시','food','외식'),
  ('이재모 피자','food','외식'),
  ('연미정','food','외식'),
  ('에버랜드 중국집','food','외식'),
  ('맥도날드','food','외식'),
  ('햄버거 구입','food','외식'),
  ('숙골 순대집','food','외식'),
  ('광화문 허니 떡볶이','food','외식'),
  ('롯데리아','food','외식'),
  ('마라탕 구매','food','외식'),
  ('맘스터치','food','외식'),
  ('휴게소 음식 구매','food','외식'),
  ('이자영 데이트','food','외식'),
  ('야구 경기장 배달','food','배달'),
  ('편의점','food','카페·간식'),
  ('국민대 편의점','food','카페·간식'),
  ('투썸플레이스','food','카페·간식'),
  ('롯데월드 간식','food','카페·간식'),
  ('붕어빵 + 계란빵','food','카페·간식'),
  ('세븐 일레븐','food','카페·간식'),
  ('아그작 케이크','food','카페·간식'),
  ('이설하베이커리','food','카페·간식'),
  ('크레페 구매','food','카페·간식'),
  ('메가박스 스낵 구매','food','카페·간식'),
  ('에버랜드 음료수 구입','food','카페·간식'),
  ('에버랜드 간식 구매','food','카페·간식'),
  ('에버랜드 CU','food','카페·간식'),
  ('츄러스 + 핫도그','food','카페·간식'),
  ('보드게임 음료 주문','food','카페·간식'),
  ('어묵 구매','food','카페·간식'),
  ('민속촌 간식','food','카페·간식'),
  ('매라봉봉 카페','food','카페·간식'),
  ('빵 구매','food','카페·간식'),
  ('명란 소금빵','food','카페·간식'),
  ('파인애플 주스','food','카페·간식'),
  ('계란빵 구매','food','카페·간식'),
  ('휴게소 생수 구매','food','카페·간식'),
  ('붕어빵 구매','food','카페·간식'),
  ('마트 음료수 구매','food','카페·간식'),
  ('계란빵 및 붕어빵','food','카페·간식'),
  ('롯데월드 생수','food','카페·간식'),
  ('음료수 구매','food','카페·간식'),
  ('호두과자','food','카페·간식'),
  ('국화빵','food','카페·간식'),
  ('이마트 24','food','카페·간식'),
  ('CU','food','카페·간식'),
  ('세븐일레븐','food','카페·간식'),
  ('스타벅스','food','카페·간식'),
  ('한정선','food','카페·간식'),
  ('농협 식품 구매','food','장보기'),
  ('야구장','leisure','문화생활'),
  ('롯데월드 티켓','leisure','문화생활'),
  ('롯데월드','leisure','문화생활'),
  ('롯데월드 락커 대여','leisure','문화생활'),
  ('키크니 전시회','leisure','문화생활'),
  ('아쿠아리움','leisure','문화생활'),
  ('영화 결제','leisure','문화생활'),
  ('메가박스','leisure','문화생활'),
  ('롯데시네마','leisure','문화생활'),
  ('테르메덴','leisure','문화생활'),
  ('엑티비티아레나','leisure','문화생활'),
  ('바운스 유니버스 결제','leisure','문화생활'),
  ('한복 대여','leisure','문화생활'),
  ('교복 대여','leisure','문화생활'),
  ('인생네컷','leisure','문화생활'),
  ('네컷 사진','leisure','문화생활'),
  ('안생네컷','leisure','문화생활'),
  ('포토이즘','leisure','문화생활'),
  ('네컷 사진 키링 구매','leisure','문화생활'),
  ('에버랜드 사진 구입','leisure','문화생활'),
  ('후룸라이드 사진','leisure','문화생활'),
  ('사진관 예약','leisure','문화생활'),
  ('보드게임카페','leisure','문화생활'),
  ('보드게임 시간 결제','leisure','문화생활'),
  ('레드버튼 보드게임 카페','leisure','문화생활'),
  ('보드게임 카페','leisure','문화생활'),
  ('뽑기','leisure','문화생활'),
  ('코인 노래방','leisure','문화생활'),
  ('오락실','leisure','문화생활'),
  ('리가플스방','leisure','문화생활'),
  ('룸카페 결제','leisure','문화생활'),
  ('룸카페','leisure','문화생활'),
  ('연픽 픽 구매','leisure','문화생활'),
  ('글리치','leisure','문화생활'),
  ('카카오런 참가','leisure','운동'),
  ('여기어때','travel','숙박'),
  ('여기 어때','travel','숙박'),
  ('신라 스테이 역삼','travel','숙박'),
  ('공주 숙소 결제','travel','숙박'),
  ('주차장 결제','transport','주차'),
  ('주차비','transport','주차'),
  ('주차장 비','transport','주차'),
  ('주차장비 결제','transport','주차'),
  ('주차장비','transport','주차'),
  ('양재 주차장 결제','transport','주차'),
  ('바운스 유니버스 주차장 결제','transport','주차'),
  ('모두의 주차장','transport','주차'),
  ('주차비 결제','transport','주차'),
  ('택시비','transport','택시'),
  ('심정현 택시','transport','택시'),
  ('카카오 T','transport','택시'),
  ('렌트카 주유비 결제','transport','자동차·주유'),
  ('건대 꽃집','gifts','선물'),
  ('정현이 꽃 선물','gifts','선물'),
  ('박물관 인형 구매','gifts','선물'),
  ('50일 기념일 꽃 선물','gifts','기념일'),
  ('크리스마스 케이크','gifts','기념일'),
  ('편의점 우산 구매','ledger_living','생필품'),
  ('구충제 구입','health','약국');

 -- Groups: existing ones are renamed and reordered, a missing one is created.
 insert into public.category_groups(user_id,name,transaction_type,system_key,sort_order)
  select p_user,name,'expense',key,rank from v2_groups on conflict(user_id,system_key) do nothing;
 update public.category_groups g set name=v.name,sort_order=v.rank from v2_groups v
  where g.user_id=p_user and g.system_key=v.key and (g.name,g.sort_order) is distinct from (v.name,v.rank);
 select id into food_id from public.category_groups where user_id=p_user and system_key='food';
 select id into other_id from public.category_groups where user_id=p_user and system_key='other';
 select c.id into date_id from public.categories c join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id
  where c.user_id=p_user and g.system_key='ledger_relations' and c.name='데이트';

 -- Where every confirmed spending line is reported today, frozen before anything moves.
 create temporary table v2_effective as
  select s.transaction_id,s.category_id as source_id,coalesce(o.category_id,s.category_id) as category_id
  from (select transaction_id,category_id from public.transaction_splits where user_id=p_user
        union select transaction_id,category_id from public.transfer_fees where user_id=p_user) s
  left join public.transaction_category_overrides o
   on o.user_id=p_user and o.transaction_id=s.transaction_id and o.source_category_id=s.category_id;

 if date_id is not null then
  select string_agg(distinct t.merchant,', ') into missing from v2_effective e
  join public.transactions t on t.user_id=p_user and t.id=e.transaction_id
  where e.category_id=date_id and not exists(select 1 from v2_date d where d.merchant=t.merchant);
  if missing is not null then raise exception 'DATE_MERCHANT_UNMAPPED: %',missing using errcode='22023'; end if;
 end if;

 create temporary table v2_cats as
  select c.id,c.name as old_name,g.system_key as from_group,c.is_active as was_active,c.expense_account_id,p.grp,p.name as final_name,
   (select count(*) from public.transaction_splits x where x.user_id=p_user and x.category_id=c.id)
   +(select count(*) from public.transfer_fees x where x.user_id=p_user and x.category_id=c.id)
   +(select count(*) from public.refund_allocations x where x.user_id=p_user and x.category_id=c.id)
   +(select count(*) from public.loan_payments x where x.user_id=p_user and x.interest_category_id=c.id) as usage,
   false as survivor,null::uuid as into_id
  from public.categories c join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id
  left join v2_plan p on p.from_group=g.system_key and p.from_name=c.name
  where c.user_id=p_user and c.transaction_type='expense';
 -- Of the categories that become one, the one with the most history keeps its id; the rest hand theirs over.
 update v2_cats v set survivor=true from (
  select distinct on (grp,final_name) id from v2_cats where grp is not null
  order by grp,final_name,usage desc,was_active desc,(from_group=grp and old_name=final_name) desc,id
 ) s where v.id=s.id;
 for item in select f.* from v2_final f where not exists(select 1 from v2_cats v where v.survivor and v.grp=f.grp and v.final_name=f.name) loop
  insert into public.financial_accounts(user_id,name,kind,currency) values(p_user,item.name,'expense','KRW') returning id into account;
  insert into public.categories(user_id,parent_id,transaction_type,name,expense_account_id,sort_order)
  select p_user,g.id,'expense',item.name,account,item.rank from public.category_groups g where g.user_id=p_user and g.system_key=item.grp
  returning id into created;
  insert into v2_cats values(created,item.name,item.grp,true,account,item.grp,item.name,0,true,null);
 end loop;
 update v2_cats v set into_id=s.id from v2_cats s
  where s.survivor and not v.survivor and v.grp is not null and s.grp=v.grp and s.final_name=v.final_name;

 if exists(select 1 from public.loans l join v2_cats v on v.id=l.interest_category_id
   where l.user_id=p_user and (v.into_id is not null or v.id=date_id)) then
  raise exception 'LOAN_INTEREST_CATEGORY_RETIRED' using errcode='22023';
 end if;

 -- Targets, from what the '관계' categories said and from the free tags that were used as targets.
 insert into public.transaction_targets(user_id,transaction_id,target_id)
 select distinct on (e.transaction_id) p_user,e.transaction_id,t.id from v2_effective e
 join public.categories c on c.user_id=p_user and c.id=e.category_id
 join public.category_groups g on g.user_id=p_user and g.id=c.parent_id and g.system_key='ledger_relations'
 join public.spending_targets t on t.user_id=p_user
  and t.name=case c.name when '데이트' then '연인' when '모임' then '친구' when '가족' then '가족' end
 order by e.transaction_id,case c.name when '데이트' then 1 when '가족' then 2 else 3 end
 on conflict(user_id,transaction_id) do nothing;
 insert into public.transaction_targets(user_id,transaction_id,target_id)
 select distinct on (a.transaction_id) p_user,a.transaction_id,t.id from public.transaction_annotations a
 join public.transactions x on x.user_id=p_user and x.id=a.transaction_id
  and x.kind in ('purchase_cash','purchase_debit','purchase_credit','transfer_fee','loan_interest')
 cross join lateral unnest(a.tags) tag(name)
 join public.spending_targets t on t.user_id=p_user
  and t.name=case tag.name when '애인' then '연인' when '지인' then '친구' when '가족' then '가족' end
 where a.user_id=p_user
 order by a.transaction_id,case tag.name when '애인' then 1 when '가족' then 2 else 3 end
 on conflict(user_id,transaction_id) do nothing;

 -- A category brought back is no longer merged away: its transactions return home, unless moved there by hand.
 delete from public.transaction_category_overrides o using v2_cats v
  where o.user_id=p_user and o.source_category_id=v.id and v.survivor and not v.was_active
  and not exists(select 1 from public.audit_logs l where l.user_id=p_user and l.entity_id=o.transaction_id
   and l.action='transaction_category_changed' and l.details->>'source_category_id'=o.source_category_id::text);
 -- Transactions moved into a category that hands over follow it, or go back home when that is their own.
 delete from public.transaction_category_overrides o using v2_cats v
  where o.user_id=p_user and o.category_id=v.id and v.into_id is not null and o.source_category_id=v.into_id;
 update public.transaction_category_overrides o set category_id=v.into_id,updated_at=now() from v2_cats v
  where o.user_id=p_user and o.category_id=v.id and v.into_id is not null;
 insert into public.transaction_category_overrides(user_id,transaction_id,source_category_id,category_id)
  select distinct p_user,x.transaction_id,v.id,v.into_id from v2_cats v
  join (
   select transaction_id,category_id from public.transaction_splits where user_id=p_user
   union all select transaction_id,category_id from public.transfer_fees where user_id=p_user
   union all select interest_transaction_id,interest_category_id from public.loan_payments
    where user_id=p_user and interest_transaction_id is not null
   union all select m.original_purchase_id,a.category_id from public.refund_allocations a
    join public.account_movements m on m.user_id=a.user_id and m.transaction_id=a.transaction_id
    where a.user_id=p_user and m.original_purchase_id is not null
  ) x on x.category_id=v.id
  where v.into_id is not null
 on conflict(user_id,transaction_id,source_category_id) do nothing;
 -- '데이트' transactions, one by one, by merchant.
 insert into public.transaction_category_overrides(user_id,transaction_id,source_category_id,category_id)
  select p_user,e.transaction_id,e.source_id,s.id from v2_effective e
  join public.transactions t on t.user_id=p_user and t.id=e.transaction_id
  join v2_date d on d.merchant=t.merchant
  join v2_cats s on s.survivor and s.grp=d.grp and s.final_name=d.name
  where e.category_id=date_id and e.source_id<>s.id
 on conflict(user_id,transaction_id,source_category_id) do update set category_id=excluded.category_id,updated_at=now();
 delete from public.transaction_category_overrides o using v2_effective e,public.transactions t,v2_date d,v2_cats s
  where o.user_id=p_user and o.transaction_id=e.transaction_id and o.source_category_id=e.source_id
  and e.category_id=date_id and t.user_id=p_user and t.id=e.transaction_id and d.merchant=t.merchant
  and s.survivor and s.grp=d.grp and s.final_name=d.name and e.source_id=s.id;

 -- Categories take their place. Kept ones are renamed with their expense account; merged ones are retired.
 update public.categories c set parent_id=g.id,name=v.final_name,sort_order=f.rank,is_active=true,updated_at=now()
  from v2_cats v join v2_final f on f.grp=v.grp and f.name=v.final_name
  join public.category_groups g on g.user_id=p_user and g.system_key=v.grp
  where c.user_id=p_user and c.id=v.id and v.survivor;
 update public.financial_accounts a set name=v.final_name from v2_cats v
  where a.user_id=p_user and a.id=v.expense_account_id and v.survivor and a.name=v.old_name and v.old_name<>v.final_name;
 update public.categories c set parent_id=g.id,is_active=false,updated_at=now()
  from v2_cats v join public.category_groups g on g.user_id=p_user and g.system_key=v.grp
  where c.user_id=p_user and c.id=v.id and v.into_id is not null;
 update public.categories set parent_id=other_id,is_active=false,updated_at=now() where user_id=p_user and id=date_id;
 -- Categories the owner added to a group that goes away move to '기타'.
 update public.categories c set parent_id=other_id,updated_at=now() from public.category_groups g
  where c.user_id=p_user and g.user_id=p_user and g.id=c.parent_id and g.system_key in ('ledger_relations','ledger_events');

 -- Settings that point at a category follow it.
 update public.merchant_category_rules r set category_id=v.into_id from v2_cats v
  where r.user_id=p_user and r.category_id=v.id and v.into_id is not null;
 update public.merchant_category_rules r set category_id=s.id from v2_date d,v2_cats s
  where r.user_id=p_user and r.category_id=date_id and d.merchant=r.merchant and s.survivor and s.grp=d.grp and s.final_name=d.name;
 update public.merchant_category_rules r set category_id=s.id from v2_cats s
  where r.user_id=p_user and r.category_id=date_id and s.survivor and s.grp='other' and s.final_name='미분류';
 update public.recurring_service_revisions r set category_id=coalesce(v.into_id,s.id) from v2_cats v,v2_cats s
  where r.user_id=p_user and r.category_id=v.id and (v.into_id is not null or v.id=date_id)
  and s.survivor and s.grp='other' and s.final_name='미분류';
 update public.card_benefit_terms t set
  category_id=coalesce((select v.into_id from v2_cats v where v.id=t.category_id and v.into_id is not null),t.category_id),
  excluded_category_ids=array(select distinct coalesce(v.into_id,x) from unnest(t.excluded_category_ids) x
   left join v2_cats v on v.id=x and v.into_id is not null),
  rules=(select coalesce(jsonb_agg(case when jsonb_typeof(r->'category_ids')='array' then jsonb_set(r,'{category_ids}',
    (select coalesce(jsonb_agg(distinct coalesce(v.into_id::text,x)),'[]'::jsonb) from jsonb_array_elements_text(r->'category_ids') x
     left join v2_cats v on v.id::text=x and v.into_id is not null)) else r end order by n),'[]'::jsonb)
   from jsonb_array_elements(t.rules) with ordinality e(r,n))
  where t.user_id=p_user and exists(select 1 from v2_cats v where v.into_id is not null
   and (t.category_id=v.id or v.id=any(t.excluded_category_ids) or t.rules::text like '%'||v.id::text||'%'));
 -- Payments still waiting for review take the new category directly; '데이트' ones are left for review as 미분류.
 update public.pending_purchase_splits s set category_id=v.into_id from v2_cats v,public.pending_transactions p
  where v.into_id is not null and s.user_id=p_user and s.category_id=v.id
  and p.user_id=s.user_id and p.id=s.pending_id and p.status in ('pending_review','duplicate_suspected')
  and not exists(select 1 from public.pending_purchase_splits t where t.user_id=s.user_id and t.pending_id=s.pending_id and t.category_id=v.into_id);
 insert into public.pending_transaction_targets(user_id,pending_id,target_id)
  select p_user,p.id,t.id from public.pending_transactions p join public.spending_targets t on t.user_id=p_user and t.name='연인'
  where p.user_id=p_user and p.category_id=date_id and p.status in ('pending_review','duplicate_suspected')
 on conflict(user_id,pending_id) do nothing;
 update public.pending_transactions p set category_id=coalesce(v.into_id,s.id) from v2_cats v,v2_cats s
  where p.user_id=p_user and p.category_id=v.id and (v.into_id is not null or v.id=date_id)
  and p.status in ('pending_review','duplicate_suspected') and s.survivor and s.grp='other' and s.final_name='미분류';

 -- Budgets set on a category add up on its group. '데이트' was mostly food, so its budget goes to 식비.
 insert into public.monthly_budgets(user_id,budget_month,group_id,amount_minor)
  select p_user,b.budget_month,case when c.id=date_id then food_id else c.parent_id end,sum(b.amount_minor)
  from public.monthly_budgets b join public.categories c on c.user_id=p_user and c.id=b.category_id
  where b.user_id=p_user and b.category_id is not null and b.amount_minor is not null
  group by b.budget_month,case when c.id=date_id then food_id else c.parent_id end;
 delete from public.monthly_budgets where user_id=p_user and category_id is not null;

 -- A merged category that was never used is removed with its expense account.
 for item in select v.id,v.expense_account_id from v2_cats v where v.into_id is not null and v.usage=0 loop
  begin
   delete from public.categories where user_id=p_user and id=item.id
    and not exists(select 1 from public.transaction_category_overrides o where o.user_id=p_user
     and (o.source_category_id=item.id or o.category_id=item.id));
   if found then delete from public.financial_accounts where user_id=p_user and id=item.expense_account_id
    and not exists(select 1 from public.ledger_entries e where e.user_id=p_user and e.account_id=item.expense_account_id);
   end if;
  exception when foreign_key_violation then null;
  end;
 end loop;
 delete from public.category_groups g where g.user_id=p_user and g.system_key in ('ledger_relations','ledger_events')
  and not exists(select 1 from public.categories c where c.user_id=p_user and c.parent_id=g.id);

 insert into public.transaction_merchant_overrides(user_id,transaction_id,merchant)
  select p_user,id,'이자영' from public.transactions where user_id=p_user and merchant='이자영 데이트'
 on conflict(user_id,transaction_id) do nothing;

 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(p_user,'category_catalog',p_user,'spending_catalog_reorganized',jsonb_build_object(
  'overrides',(select count(*) from public.transaction_category_overrides where user_id=p_user),
  'targets',(select count(*) from public.transaction_targets where user_id=p_user)));
 drop table v2_groups,v2_final,v2_plan,v2_date,v2_cats,v2_effective;
end;
$$;
revoke all on function private.reorganize_spending_catalog_v2(uuid) from public,anon,authenticated;

do $$
declare owner_id uuid;
begin
 for owner_id in select user_id from public.category_groups where system_key='ledger_relations' and transaction_type='expense' loop
  perform private.reorganize_spending_catalog_v2(owner_id);
 end loop;
 for owner_id in select user_id from public.categories union select user_id from public.financial_accounts loop
  perform private.ensure_spending_targets(owner_id);
 end loop;
end;
$$;

-- Any other category budget moves to its category's group the same way.
insert into public.monthly_budgets(user_id,budget_month,group_id,amount_minor)
 select b.user_id,b.budget_month,c.parent_id,sum(b.amount_minor) from public.monthly_budgets b
 join public.categories c on c.user_id=b.user_id and c.id=b.category_id
 join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id and g.transaction_type='expense'
 where b.category_id is not null and b.amount_minor is not null
 group by b.user_id,b.budget_month,c.parent_id
on conflict(user_id,budget_month,category_id,group_id) do update set amount_minor=public.monthly_budgets.amount_minor+excluded.amount_minor;
delete from public.monthly_budgets where category_id is not null;
alter table public.monthly_budgets drop column category_id;
alter table public.monthly_budgets add constraint monthly_budget_key unique nulls not distinct(user_id,budget_month,group_id);

-- 5. Budget functions, per group. Categories are still listed with their spending, under their group.
create or replace function public.get_monthly_budget(p_month date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
 uid uuid := auth.uid();
 summary jsonb;
 total jsonb;
 shift bigint;
 category_rows jsonb;
 group_rows jsonb;
begin
 summary := public.summarize_confirmed_purchases(p_month);
 select coalesce(sum(s.amount_minor),0) into shift from private.installment_budget_shift(p_month) s;
 select jsonb_build_object('amount_minor',amount_minor::text,'version',version) into total
 from public.monthly_budgets where user_id=uid and budget_month=p_month and group_id is null;
 with spent as (
  select c.id,c.name,c.parent_id,c.sort_order,c.is_active,
   coalesce((expenditure.item->>'amount_minor')::bigint,0)+coalesce(moved.amount_minor,0) as amount
  from public.categories c
  join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id and a.currency='KRW' and a.kind='expense'
  left join lateral (
   select item from jsonb_array_elements(summary->'categories') item where item->>'id'=c.id::text
  ) expenditure on true
  left join private.installment_budget_shift(p_month) moved on moved.category_id=c.id
  where c.user_id=uid
 ), groups as (
  select g.id,g.name,g.sort_order,coalesce(sum(s.amount),0) as amount,b.amount_minor as budget,b.version
  from public.category_groups g
  left join spent s on s.parent_id=g.id
  left join public.monthly_budgets b on b.user_id=uid and b.budget_month=p_month and b.group_id=g.id
  where g.user_id=uid and g.transaction_type='expense'
  group by g.id,g.name,g.sort_order,b.amount_minor,b.version
  having count(s.id)>0 or b.version is not null
 )
 select (select coalesce(jsonb_agg(jsonb_build_object('category_id',s.id,'name',s.name,'group_id',s.parent_id,
    'is_active',s.is_active,'spent_minor',s.amount::text,'amount_minor',null,'version',null)
    order by g.sort_order,s.sort_order,s.name,s.id),'[]'::jsonb)
   from spent s join public.category_groups g on g.user_id=uid and g.id=s.parent_id),
  (select coalesce(jsonb_agg(jsonb_build_object('group_id',id,'name',name,'sort_order',sort_order,
    'spent_minor',amount::text,'amount_minor',budget::text,'version',version) order by sort_order,name,id),'[]'::jsonb) from groups)
 into category_rows,group_rows;
 return jsonb_build_object('month',summary->>'month','spent_minor',((summary->>'spending_minor')::bigint+shift)::text,
  'total',total,'groups',group_rows,'categories',category_rows);
end;
$$;

drop function public.save_monthly_budget(date,uuid,text,integer);
-- Expected version 0 creates a missing budget. A null amount removes a versioned budget. A null group is the month total.
create function public.save_monthly_budget(
 p_month date,p_group_id uuid,p_amount_minor text,p_expected_version integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 row_before public.monthly_budgets%rowtype;
 row_after public.monthly_budgets%rowtype;
 amount bigint;
 action text := 'save';
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_month is null or p_month not between date '1900-01-01' and date '9998-12-01' or extract(day from p_month)<>1
  or p_expected_version is null or p_expected_version<0
  or (p_amount_minor is null and p_expected_version=0)
  or (p_amount_minor is not null and p_amount_minor !~ '^(0|[1-9][0-9]{0,18})$')
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 amount := p_amount_minor::bigint;
 if p_group_id is not null and not exists (
  select 1 from public.category_groups g where g.user_id=uid and g.id=p_group_id and g.transaction_type='expense'
 ) then raise exception 'BUDGET_GROUP_NOT_FOUND' using errcode='P0002'; end if;

 if p_expected_version=0 then
  insert into public.monthly_budgets(user_id,budget_month,group_id,amount_minor)
  values(uid,p_month,p_group_id,amount)
  on conflict (user_id,budget_month,group_id) do nothing returning * into row_after;
  if not found then raise exception 'BUDGET_VERSION_CHANGED' using errcode='P0001'; end if;
 else
  select * into row_before from public.monthly_budgets
  where user_id=uid and budget_month=p_month and group_id is not distinct from p_group_id for update;
  if not found or row_before.version<>p_expected_version then
   raise exception 'BUDGET_VERSION_CHANGED' using errcode='P0001';
  end if;
  if row_before.amount_minor is not distinct from amount then
   return jsonb_build_object('version',row_before.version,'amount_minor',p_amount_minor);
  end if;
  if amount is null then action := 'remove'; end if;
  -- Retain the version after removal so an older edit cannot overwrite a new budget.
  update public.monthly_budgets set amount_minor=amount,version=version+1,updated_at=now()
  where user_id=uid and id=row_before.id returning * into row_after;
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'monthly_budget',coalesce(row_after.id,row_before.id),action,jsonb_build_object(
  'month',p_month,'group_id',p_group_id,'before_minor',row_before.amount_minor::text,'after_minor',p_amount_minor));
 return jsonb_build_object('version',row_after.version,'amount_minor',p_amount_minor);
end;
$$;
revoke all on function public.save_monthly_budget(date,uuid,text,integer) from public,anon;
grant execute on function public.save_monthly_budget(date,uuid,text,integer) to authenticated;

-- A failed version check rolls back every change. Sorting avoids cross-batch lock inversions.
create or replace function public.save_budget_allocations(p_month date,p_changes jsonb) returns void
language plpgsql set search_path='' as $$
declare change record;
begin
 if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if jsonb_typeof(p_changes) is distinct from 'array' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if jsonb_array_length(p_changes) not between 1 and 512 or exists (
  select 1 from jsonb_to_recordset(p_changes) c(group_id uuid,amount_minor text,expected_version integer)
  group by c.group_id having count(*)>1
 ) then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 for change in select * from jsonb_to_recordset(p_changes) c(group_id uuid,amount_minor text,expected_version integer)
   order by c.group_id nulls first
 loop
  perform public.save_monthly_budget(p_month,change.group_id,change.amount_minor,change.expected_version);
 end loop;
end;
$$;

create or replace function public.category_usage(p_id uuid) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
  'pending',(select count(*) from public.pending_transactions p where p.user_id=c.user_id
    and p.status in ('pending_review','duplicate_suspected') and (p.category_id=c.id or exists(
     select 1 from public.pending_purchase_splits s where s.user_id=p.user_id and s.pending_id=p.id and s.category_id=c.id))),
  'confirmed',(select count(*) from (
    select s.transaction_id from public.reporting_purchase_categories s where s.user_id=c.user_id and s.category_id=c.id
    union select s.transaction_id from public.reporting_refund_categories s where s.user_id=c.user_id and s.category_id=c.id
    union select s.transaction_id from public.reporting_fee_categories s where s.user_id=c.user_id and s.category_id=c.id
  ) usage),
  'rules',(select count(*) from public.merchant_category_rules r where r.user_id=c.user_id and r.category_id=c.id)
 )
 from public.categories c where c.user_id=(select auth.uid()) and c.id=p_id
$$;

-- 6. A new owner starts with this catalog and the default targets.
create or replace function private.initialize_category_catalog(p_user uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
 spec record;
 child record;
 parent uuid;
 account uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended('category-catalog:' || p_user::text,0));
 perform private.ensure_spending_targets(p_user);
 if exists(select 1 from public.category_groups where user_id=p_user and system_key='food') then return; end if;
 for spec in select * from (values
  ('food','식비','expense',10,array['외식','카페·간식','배달','술','장보기']),
  ('housing','고정비','expense',20,array['월세·관리비','공과금','통신비','구독','보험료']),
  ('transport','교통','expense',30,array['대중교통','택시','자동차·주유','주차','공유 이동수단']),
  ('shopping','쇼핑·꾸밈','expense',40,array['의류','잡화','미용','전자기기']),
  ('ledger_living','생활','expense',50,array['생필품','주방·욕실','가구·가전']),
  ('leisure','여가','expense',60,array['문화생활','운동','모임']),
  ('travel','여행','expense',70,array['숙박','교통','식비','활동','쇼핑']),
  ('education','자기개발','expense',80,array['자격증','강의','도서·학습']),
  ('health','의료·건강','expense',90,array['병원','약국','건강검진','영양제·건강용품']),
  ('gifts','선물·경조','expense',100,array['선물','경조사','기념일','가족 지원','명절']),
  ('fees','금융·세금','expense',110,array['대출이자','세금','수수료']),
  ('other','기타','expense',120,array['미분류','기타 지출']),
  ('work','근로·사업 소득','income',130,array['급여','상여금','아르바이트','사업·프리랜서 소득','기타 근로소득']),
  ('investment','금융·투자 수익','income',140,array['이자','배당금','실현 투자수익','기타 금융수익']),
  ('other_income','기타 수입','income',150,array['용돈','지원금','상금·포상금','중고 거래 수입','캐시백·리워드','기타 수입','미분류 수입'])
 ) as v(key,name,kind,rank,children) loop
  insert into public.category_groups(user_id,name,transaction_type,system_key,sort_order)
  values(p_user,spec.name,spec.kind,spec.key,spec.rank) returning id into parent;
  for child in select * from unnest(spec.children) with ordinality as v(name,position) loop
   account := null;
   if spec.kind='expense' then
    insert into public.financial_accounts(user_id,name,kind,currency)
    values(p_user,child.name,'expense','KRW') returning id into account;
   end if;
   insert into public.categories(user_id,parent_id,transaction_type,name,expense_account_id,system_key,sort_order)
   values(p_user,parent,spec.kind,child.name,account,spec.key || '/' || child.position,(child.position*10)::integer);
  end loop;
 end loop;
 insert into public.tags(user_id,name)
 select p_user, name from unnest(array['러닝','여행','업무','학습','AI 도구','특별 지출']) name
 on conflict(user_id,name) do nothing;
end;
$$;
-- Monthly closings keep the budget as it is now set: per group, with minor categories listed only for their spending.
create or replace function public.monthly_closing_ledger_snapshot(p_month date) returns jsonb
language sql stable set search_path = '' as $$
 with bounds as (
  select (p_month::timestamp at time zone 'Asia/Seoul') as month_start,
   ((p_month+interval '1 month') at time zone 'Asia/Seoul') as month_end
 ), budget as (
  select public.get_monthly_budget(p_month) as details
 ), accounts as (
  select a.id,a.name,a.kind,calculated.balance
  from public.financial_accounts a cross join bounds b
  left join lateral public.calculate_account_balance(a.id,b.month_end-interval '1 microsecond') calculated on true
  where a.user_id=(select auth.uid()) and a.currency='KRW' and a.kind in ('asset','liability')
   and (calculated.balance is not null or exists (
    select 1 from public.ledger_entries e
    join public.transactions t on t.user_id=e.user_id and t.id=e.transaction_id
    where e.user_id=a.user_id and e.account_id=a.id and t.occurred_at<b.month_end
   ))
 )
 select jsonb_build_object(
  'schema_version',1,'period_start',to_char(b.month_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'period_end',to_char(b.month_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'ledger',public.summarize_confirmed_purchases(p_month),
  'ledger_revision',(
   select md5(coalesce(string_agg(t.id::text,',' order by t.id),''))
   from public.transactions t
   where t.user_id=(select auth.uid()) and t.currency='KRW' and t.occurred_at>=b.month_start and t.occurred_at<b.month_end
  ),
  'budget',jsonb_build_object('total',budget.details->'total',
   'groups',coalesce((
    select jsonb_agg(jsonb_build_object('group_id',item->'group_id','name',item->'name',
     'amount_minor',item->'amount_minor','spent_minor',item->'spent_minor') order by (item->>'sort_order')::integer,item->>'group_id')
    from jsonb_array_elements(budget.details->'groups') item
    where item->>'amount_minor' is not null or item->>'spent_minor'<>'0'
   ),'[]'::jsonb),
   'categories',coalesce((
    select jsonb_agg(jsonb_build_object('category_id',item->'category_id','name',item->'name',
     'amount_minor',null,'spent_minor',item->'spent_minor') order by item->>'category_id')
    from jsonb_array_elements(budget.details->'categories') item
    where item->>'spent_minor'<>'0'
   ),'[]'::jsonb)),
  'accounts',coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'kind',a.kind,'balance_minor',a.balance::text) order by a.kind,a.id)
   from accounts a
  ),'[]'::jsonb),
  'known_net_assets_minor',(
   select sum(case when a.kind='liability' then -a.balance else a.balance end)::text from accounts a
  ),
  'unknown_balance_count',(select count(*) from accounts a where a.balance is null)
 )
 from bounds b cross join budget;
$$;
