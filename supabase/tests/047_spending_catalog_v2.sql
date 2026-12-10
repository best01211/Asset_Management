-- The catalog of 2026-12-09, as production has it, moves to the catalog agreed on 2026-12-10.
begin;
select set_config('v2.owner','47474747-0000-4000-8000-000000000001',true);
do $$
declare
 uid uuid:=current_setting('v2.owner')::uuid;
 spec record;
 child record;
 parent uuid;
 account uuid;
begin
 -- A trailing * marks a category retired on 2026-12-09. Everything starts active so the test can post to it.
 for spec in select * from (values
  ('food','식비',10,array['외식','카페·간식','카페·음료*','배달','술','장보기']),
  ('ledger_relations','관계',20,array['데이트','선물','모임','가족','경조사']),
  ('leisure','여가',30,array['문화생활','운동','여행','영화·공연*','게임·취미','OTT*','취미 용품*','기타 여가비*']),
  ('housing','고정비',40,array['통신비','구독','보험료','관리비','기타 주거비*']),
  ('transport','교통',50,array['대중교통','택시','자동차','주차비*','공유 이동수단*','기타 교통비*']),
  ('shopping','쇼핑·꾸밈',60,array['미용','생필품*','의류','잡화','전자기기','기타 쇼핑*']),
  ('education','자기개발',70,array['자격증','강의','도서','학습 용품*','기타 교육비*']),
  ('health','의료·건강',80,array['약국','병원','건강검진*','영양제·건강용품','건강용품*','기타 의료비*']),
  ('ledger_living','생활용품',90,array['생필품','주방/욕실*','가구·가전','기타*']),
  ('fees','금융·세금',100,array['대출이자*','대출이자','세금','금융 관련 세금*','수수료','기타 금융비용*']),
  ('other','기타',110,array['미분류','기타 지출']),
  ('travel','여행',900,array['숙박*','여행 교통*','여행 활동*','여행 식비*','여행 쇼핑*','기타 여행비*']),
  ('gifts','선물·경조',910,array['선물*','기념일*','부의금*','가족 지원*','기타 경조비*']),
  ('ledger_events','이벤트비',920,array['명절*','웨딩*'])
 ) v(key,name,rank,children) loop
  insert into public.category_groups(user_id,name,transaction_type,system_key,sort_order)
  values(uid,spec.name,'expense',spec.key,spec.rank) returning id into parent;
  for child in select * from unnest(spec.children) with ordinality v(name,position) loop
   insert into public.financial_accounts(user_id,name,kind,currency) values(uid,rtrim(child.name,'*'),'expense','KRW')
   returning id into account;
   insert into public.categories(user_id,parent_id,transaction_type,name,expense_account_id,system_key,sort_order)
   values(uid,parent,'expense',rtrim(child.name,'*'),account,spec.key||'/'||child.position,child.position*10);
  end loop;
 end loop;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('v2.owner'),true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('V2 bank','asset');
 spec record;
 category uuid;
 draft uuid;
 posted uuid;
begin
 perform public.record_account_opening_balance(bank,'1000000','2024-01-01T00:00:00+09:00');
 for spec in select * from (values
  ('sushi','스시','ledger_relations','데이트',10000,array['애인']),
  ('stay','여기어때','ledger_relations','데이트',50000,array[]::text[]),
  ('date_parking','주차비','ledger_relations','데이트',3000,array[]::text[]),
  ('renamed','이자영 데이트','ledger_relations','데이트',4000,array[]::text[]),
  ('friends','Friends dinner','ledger_relations','모임',20000,array[]::text[]),
  ('parking','주차장비','transport','주차비',5000,array[]::text[]),
  ('youtube','YouTube','leisure','OTT',14000,array[]::text[]),
  ('parents','Parents','ledger_relations','가족',30000,array[]::text[]),
  ('flowers','Flowers','ledger_relations','선물',15000,array[]::text[]),
  ('trip','Trip','leisure','여행',40000,array[]::text[]),
  ('coffee','Coffee','food','카페·간식',5000,array['개인']),
  ('coworker','Coworker show','leisure','문화생활',7000,array['지인']),
  ('manual','Manual move','other','미분류',6000,array[]::text[])
 ) v(key,merchant,grp,name,amount,tags) loop
  select c.id into category from public.categories c join public.category_groups g on g.id=c.parent_id
   where g.system_key=spec.grp and c.name=spec.name and c.sort_order=(
    select min(x.sort_order) from public.categories x where x.parent_id=g.id and x.name=spec.name);
  draft:=public.create_pending_expense(spec.merchant,spec.amount,'2024-12-05T12:00:00+09:00','cash',bank,category);
  posted:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
  if cardinality(spec.tags)>0 then perform public.save_transaction_annotation(posted,0,'',spec.tags); end if;
  perform set_config('v2.'||spec.key,posted::text,true);
  perform set_config('v2.cat_'||spec.key,category::text,true);
 end loop;
 -- Moved by hand on the web: stays where the owner put it.
 perform public.move_transaction_category(current_setting('v2.manual')::uuid,current_setting('v2.cat_manual')::uuid,
  current_setting('v2.cat_manual')::uuid,(select c.id from public.categories c join public.category_groups g on g.id=c.parent_id
   where g.system_key='leisure' and c.name='문화생활'));
end;
$$;

reset role;
do $$
declare
 uid uuid:=current_setting('v2.owner')::uuid;
 item record;
 dated uuid;
 ledger_before bigint;
 splits_before bigint;
 failed boolean:=false;
begin
 -- What 2026-12-09 did: retire the starred categories and report OTT and 주차비 elsewhere.
 update public.categories c set is_active=false from public.category_groups g where g.id=c.parent_id and c.user_id=uid
  and ((g.system_key,c.name,c.sort_order) in (('food','카페·음료',30),('leisure','영화·공연',40),('leisure','OTT',60),
   ('leisure','취미 용품',70),('leisure','기타 여가비',80),('housing','기타 주거비',50),('transport','주차비',40),
   ('transport','공유 이동수단',50),('transport','기타 교통비',60),('shopping','생필품',20),('shopping','기타 쇼핑',60),
   ('education','학습 용품',40),('education','기타 교육비',50),('health','건강검진',30),('health','건강용품',50),
   ('health','기타 의료비',60),('ledger_living','주방/욕실',20),('ledger_living','기타',40),('fees','대출이자',10),
   ('fees','금융 관련 세금',40),('fees','기타 금융비용',60))
   or g.system_key in ('travel','gifts','ledger_events'));
 insert into public.transaction_category_overrides(user_id,transaction_id,source_category_id,category_id) values
  (uid,current_setting('v2.youtube')::uuid,current_setting('v2.cat_youtube')::uuid,
   (select c.id from public.categories c join public.category_groups g on g.id=c.parent_id where g.system_key='housing' and c.name='구독')),
  (uid,current_setting('v2.parking')::uuid,current_setting('v2.cat_parking')::uuid,
   (select c.id from public.categories c join public.category_groups g on g.id=c.parent_id where g.system_key='transport' and c.name='자동차'));

 -- Budgets were set per category then: the table had that shape when the migration ran.
 alter table public.monthly_budgets drop constraint monthly_budget_key, add column category_id uuid,
  add constraint monthly_budget_moving_key unique nulls not distinct(user_id,budget_month,category_id,group_id);
 insert into public.monthly_budgets(user_id,budget_month,category_id,amount_minor) values
  (uid,'2024-12-01',null,1000000),(uid,'2024-12-01',current_setting('v2.cat_sushi')::uuid,600000),
  (uid,'2024-12-01',current_setting('v2.cat_parents')::uuid,100000),
  (uid,'2024-12-01',(select c.id from public.categories c join public.category_groups g on g.id=c.parent_id
   where g.system_key='housing' and c.name='통신비'),63090);

 select count(*) into ledger_before from public.ledger_entries where user_id=uid;
 select count(*) into splits_before from public.transaction_splits where user_id=uid;

 -- A 데이트 merchant missing from the agreed list stops everything.
 dated:=current_setting('v2.cat_sushi')::uuid;
 begin
  perform set_config('request.jwt.claim.sub',uid::text,true);
  set local role authenticated;
  perform public.approve_pending_expense(public.create_pending_expense('Unknown place',1000,'2024-12-06T12:00:00+09:00','cash',
   (select id from public.financial_accounts where user_id=uid and name='V2 bank'),dated),1,gen_random_uuid());
  reset role;
  perform private.reorganize_spending_catalog_v2(uid);
 exception when invalid_parameter_value then
  failed:=sqlerrm like 'DATE_MERCHANT_UNMAPPED: Unknown place%';
 end;
 if not failed then raise exception 'unknown date merchant was not refused'; end if;
 reset role;

 perform private.reorganize_spending_catalog_v2(uid);

 if (select string_agg(g.name||'>'||c.name,',' order by g.sort_order,c.sort_order) from public.categories c
   join public.category_groups g on g.id=c.parent_id where c.user_id=uid and c.is_active and g.transaction_type='expense')
  is distinct from '식비>외식,식비>카페·간식,식비>배달,식비>술,식비>장보기,고정비>월세·관리비,고정비>공과금,고정비>통신비,고정비>구독,고정비>보험료,'
   ||'교통>대중교통,교통>택시,교통>자동차·주유,교통>주차,교통>공유 이동수단,쇼핑·꾸밈>의류,쇼핑·꾸밈>잡화,쇼핑·꾸밈>미용,쇼핑·꾸밈>전자기기,'
   ||'생활>생필품,생활>주방·욕실,생활>가구·가전,여가>문화생활,여가>운동,여가>모임,여행>숙박,여행>교통,여행>식비,여행>활동,여행>쇼핑,'
   ||'자기개발>자격증,자기개발>강의,자기개발>도서·학습,의료·건강>병원,의료·건강>약국,의료·건강>건강검진,의료·건강>영양제·건강용품,'
   ||'선물·경조>선물,선물·경조>경조사,선물·경조>기념일,선물·경조>가족 지원,선물·경조>명절,금융·세금>대출이자,금융·세금>세금,금융·세금>수수료,'
   ||'기타>미분류,기타>기타 지출'
 then raise exception 'catalog is not the agreed one'; end if;
 if exists(select 1 from public.category_groups where user_id=uid and system_key in ('ledger_relations','ledger_events'))
  or (select count(*) from public.categories where user_id=uid and name='선물')<>1
  or exists(select 1 from public.categories where user_id=uid and name in ('기타 교통비','기타 쇼핑','웨딩','카페·음료'))
  or not exists(select 1 from public.categories c join public.category_groups g on g.id=c.parent_id
   where c.user_id=uid and c.id=dated and not c.is_active and g.system_key='other')
 then raise exception 'unused categories or emptied groups left behind'; end if;
 if not exists(select 1 from public.categories c join public.financial_accounts a on a.id=c.expense_account_id
   where c.user_id=uid and c.name='공과금' and a.kind='expense')
  or not exists(select 1 from public.categories c join public.financial_accounts a on a.id=c.expense_account_id
   where c.user_id=uid and c.name='자동차·주유' and a.name='자동차·주유')
 then raise exception 'new or renamed categories lack their expense account'; end if;

 -- Each transaction is now reported under the agreed category; the ledger is untouched.
 for item in select 1 from (values
  ('sushi','food','외식'),('stay','travel','숙박'),('date_parking','transport','주차'),('renamed','food','외식'),
  ('friends','leisure','모임'),('parking','transport','주차'),('youtube','housing','구독'),('parents','gifts','가족 지원'),
  ('flowers','gifts','선물'),('trip','travel','활동'),('coffee','food','카페·간식'),('manual','leisure','문화생활')
 ) v(key,grp,name) where not exists(select 1 from public.reporting_purchase_categories r
   join public.categories c on c.id=r.category_id join public.category_groups g on g.id=c.parent_id
   where r.transaction_id=current_setting('v2.'||v.key)::uuid and g.system_key=v.grp and c.name=v.name) loop
  raise exception 'a transaction is reported in the wrong category';
 end loop;
 if exists(select 1 from public.transaction_category_overrides where transaction_id=current_setting('v2.parking')::uuid)
  or (select count(*) from public.ledger_entries where user_id=uid)<>ledger_before
  or (select count(*) from public.transaction_splits where user_id=uid)<>splits_before
 then raise exception 'a returned category kept its override or the ledger changed'; end if;

 if (select string_agg(v.key||'='||coalesce(t.name,'-'),',' order by v.key) from (values
   ('sushi'),('stay'),('date_parking'),('friends'),('parents'),('coffee'),('coworker'),('youtube')) v(key)
   left join public.transaction_targets x on x.transaction_id=current_setting('v2.'||v.key)::uuid
   left join public.spending_targets t on t.id=x.target_id)
  is distinct from 'coffee=-,coworker=친구,date_parking=연인,friends=친구,parents=가족,stay=연인,sushi=연인,youtube=-'
 then raise exception 'targets were not filled from categories and tags'; end if;
 if (select merchant from public.transaction_merchant_overrides where transaction_id=current_setting('v2.renamed')::uuid) is distinct from '이자영'
 then raise exception 'display name not set'; end if;

 if (select string_agg(coalesce(g.name,'월 전체')||'='||b.amount_minor,',' order by g.sort_order nulls first)
   from public.monthly_budgets b left join public.category_groups g on g.id=b.group_id where b.user_id=uid)
  is distinct from '월 전체=1000000,식비=600000,고정비=63090,선물·경조=100000'
  or exists(select 1 from public.monthly_budgets where user_id=uid and category_id is not null)
 then raise exception 'budgets were not moved to groups'; end if;
 -- Running it again changes nothing.
 perform private.reorganize_spending_catalog_v2(uid);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('v2.owner'),true);
do $$
declare report jsonb:=public.summarize_spending_by_target('2024-12-01','2025-01-01');
begin
 if (select t->>'amount_minor' from jsonb_array_elements(report->'targets') t where t->>'name'='연인') is distinct from '67000'
  or (select t->>'amount_minor' from jsonb_array_elements(report->'targets') t where t->>'name'='나') is distinct from '85000'
  or report->>'total_minor' is distinct from '209000'
 then raise exception 'target totals are wrong %',report; end if;
 if (select (public.get_monthly_budget('2024-12-01')->'groups'->0)->>'name') is distinct from '식비'
 then raise exception 'budget groups are not in catalog order'; end if;
end;
$$;
rollback;
