-- Expense categories, reorganized as 11 major groups with 2 to 5 minor categories each (agreed with the owner on 2026-12-09).
-- Data only, and a no-op for a catalog that does not have these names.
-- A kept category keeps its id, so its past transactions follow it without change. A category merged into another
-- is retired (is_active=false) and its confirmed transactions are reported under the kept one through
-- transaction_category_overrides, the same way a single transaction is moved on the web: ledger entries never change.

create temporary table reorg_groups(key text primary key, name text not null, rank integer not null) on commit drop;
insert into reorg_groups values
 ('food','식비',10), ('ledger_relations','관계',20), ('leisure','여가',30), ('housing','고정비',40),
 ('transport','교통',50), ('shopping','쇼핑·꾸밈',60), ('education','자기개발',70), ('health','의료·건강',80),
 ('ledger_living','생활용품',90), ('fees','금융·세금',100), ('other','기타',110),
 -- Emptied by the merges below; kept because retired categories still point at them, and shown last.
 ('travel','여행',900), ('gifts','선물·경조',910), ('ledger_events','이벤트비',920);

-- Kept categories: where they are now, then where they go.
create temporary table reorg_keep(from_group text, from_name text, to_group text, to_name text, rank integer) on commit drop;
insert into reorg_keep values
 ('food','외식','food','외식',10), ('food','간식/카페','food','카페·간식',20), ('food','배달','food','배달',30),
 ('food','술','food','술',40), ('food','식재료비','food','장보기',50),
 ('ledger_relations','데이트','ledger_relations','데이트',10), ('ledger_relations','선물','ledger_relations','선물',20),
 ('ledger_relations','모임','ledger_relations','모임',30), ('ledger_relations','가족','ledger_relations','가족',40),
 ('gifts','축의금','ledger_relations','경조사',50),
 ('leisure','문화생활','leisure','문화생활',10), ('leisure','운동','leisure','운동',20), ('leisure','여행','leisure','여행',30),
 ('leisure','게임','leisure','게임·취미',40),
 ('housing','통신비','housing','통신비',10), ('education','구독료','housing','구독',20), ('housing','보험료','housing','보험료',30),
 ('housing','관리비','housing','관리비',40),
 ('transport','대중교통비','transport','대중교통',10), ('transport','택시비','transport','택시',20),
 ('transport','주유비','transport','자동차',30),
 ('shopping','미용','shopping','미용',10), ('shopping','의류','shopping','의류',20), ('shopping','잡화','shopping','잡화',30),
 ('shopping','제품','shopping','전자기기',40),
 ('education','자격증','education','자격증',10), ('education','강의','education','강의',20), ('education','도서','education','도서',30),
 ('health','약국','health','약국',10), ('health','병원','health','병원',20), ('health','영양제','health','영양제·건강용품',30),
 ('ledger_living','소모품','ledger_living','생필품',10), ('shopping','가구·생활용품','ledger_living','가구·가전',20),
 ('housing','대출이자','fees','대출이자',10), ('housing','세금','fees','세금',20), ('fees','금융 수수료','fees','수수료',30),
 ('other','미분류','other','미분류',10), ('other','기타 지출','other','기타 지출',20);

-- Retired categories, each with the kept category (named where it is now) that takes over its transactions.
-- A null target retires a category nothing should move into.
create temporary table reorg_retire(from_group text, from_name text, into_group text, into_name text) on commit drop;
insert into reorg_retire values
 ('food','카페·음료','food','간식/카페'),
 ('leisure','OTT','education','구독료'), ('leisure','영화·공연','leisure','문화생활'), ('leisure','취미 용품','leisure','게임'),
 ('ledger_living','기타','ledger_living','소모품'), ('ledger_living','주방/욕실','ledger_living','소모품'),
 ('shopping','생필품','ledger_living','소모품'),
 ('gifts','선물','ledger_relations','선물'), ('gifts','가족 지원','ledger_relations','가족'),
 ('gifts','부의금','gifts','축의금'), ('gifts','기념일','gifts','축의금'),
 ('ledger_events','명절','gifts','축의금'), ('ledger_events','웨딩','gifts','축의금'),
 ('travel','숙박','leisure','여행'), ('travel','여행 교통','leisure','여행'), ('travel','여행 활동','leisure','여행'),
 ('travel','여행 식비','leisure','여행'), ('travel','여행 쇼핑','leisure','여행'), ('travel','기타 여행비','leisure','여행'),
 ('transport','주차비','transport','주유비'),
 ('fees','대출이자','housing','대출이자'), ('fees','금융 관련 세금','housing','세금'),
 ('health','건강용품','health','영양제'),
 ('housing','기타 주거비',null,null), ('transport','공유 이동수단',null,null), ('transport','기타 교통비',null,null),
 ('shopping','기타 쇼핑',null,null), ('health','건강검진',null,null), ('health','기타 의료비',null,null),
 ('education','학습 용품',null,null), ('education','기타 교육비',null,null), ('leisure','기타 여가비',null,null),
 ('gifts','기타 경조비',null,null), ('fees','기타 금융비용',null,null);

-- Resolve every name to an id before anything is renamed.
create temporary table reorg_ids on commit drop as
 select c.user_id, c.id, k.to_group, k.to_name, k.rank, null::uuid as into_id, 'keep' as role
 from reorg_keep k
 join public.category_groups g on g.system_key=k.from_group and g.transaction_type='expense'
 join public.categories c on c.user_id=g.user_id and c.parent_id=g.id and c.name=k.from_name;
insert into reorg_ids
 select c.user_id, c.id, null, null, null, target.id, 'retire'
 from reorg_retire r
 join public.category_groups g on g.system_key=r.from_group and g.transaction_type='expense'
 join public.categories c on c.user_id=g.user_id and c.parent_id=g.id and c.name=r.from_name
 left join public.category_groups tg on tg.user_id=c.user_id and tg.system_key=r.into_group and tg.transaction_type='expense'
 left join public.categories target on target.user_id=c.user_id and target.parent_id=tg.id and target.name=r.into_name;

do $$
begin
 if exists(select 1 from reorg_ids group by user_id,id having count(*)>1) then
  raise exception 'REORG_AMBIGUOUS_CATEGORY';
 end if;
 -- A merge must land on a category that is kept.
 if exists(select 1 from reorg_ids r where r.role='retire' and r.into_id is not null
   and not exists(select 1 from reorg_ids k where k.role='keep' and k.id=r.into_id)) then
  raise exception 'REORG_TARGET_NOT_KEPT';
 end if;
 -- Settings that point at a category are moved by hand, so stop if a retired one still has any.
 if exists(select 1 from reorg_ids r where r.role='retire' and (
   exists(select 1 from public.monthly_budgets b where b.user_id=r.user_id and b.category_id=r.id) or
   exists(select 1 from public.merchant_category_rules m where m.user_id=r.user_id and m.category_id=r.id) or
   exists(select 1 from public.card_benefit_terms t where t.user_id=r.user_id and t.category_id=r.id) or
   exists(select 1 from public.recurring_service_revisions v where v.user_id=r.user_id and v.category_id=r.id) or
   exists(select 1 from public.loans l where l.user_id=r.user_id and l.interest_category_id=r.id))) then
  raise exception 'REORG_RETIRED_CATEGORY_IN_USE';
 end if;
 -- Without a target there is nowhere to report a retired category's transactions.
 if exists(select 1 from reorg_ids r where r.role='retire' and r.into_id is null and (
   exists(select 1 from public.transaction_splits s where s.user_id=r.user_id and s.category_id=r.id) or
   exists(select 1 from public.transfer_fees f where f.user_id=r.user_id and f.category_id=r.id) or
   exists(select 1 from public.loan_payments p where p.user_id=r.user_id and p.interest_category_id=r.id) or
   exists(select 1 from public.refund_allocations a where a.user_id=r.user_id and a.category_id=r.id))) then
  raise exception 'REORG_RETIRED_CATEGORY_HAS_TRANSACTIONS';
 end if;
end;
$$;

update public.category_groups g set name=r.name, sort_order=r.rank
 from reorg_groups r where g.system_key=r.key and g.transaction_type='expense'
 and g.user_id in (select user_id from reorg_ids);

update public.categories c set parent_id=g.id, name=k.to_name, sort_order=k.rank, is_active=true, updated_at=now()
 from reorg_ids k join public.category_groups g on g.system_key=k.to_group and g.transaction_type='expense'
 where k.role='keep' and c.user_id=k.user_id and c.id=k.id and g.user_id=k.user_id;

-- Confirmed transactions of a merged category are reported under its target.
insert into public.transaction_category_overrides(user_id,transaction_id,source_category_id,category_id)
 select distinct x.user_id, x.transaction_id, r.id, r.into_id from reorg_ids r
 join (
  select user_id, transaction_id, category_id from public.transaction_splits
  union all select user_id, transaction_id, category_id from public.transfer_fees
  union all select user_id, interest_transaction_id, interest_category_id from public.loan_payments where interest_transaction_id is not null
  union all select a.user_id, m.original_purchase_id, a.category_id from public.refund_allocations a
   join public.account_movements m on m.user_id=a.user_id and m.transaction_id=a.transaction_id where m.original_purchase_id is not null
 ) x on x.user_id=r.user_id and x.category_id=r.id
 where r.role='retire' and r.into_id is not null
 on conflict(user_id,transaction_id,source_category_id) do nothing;
-- Transactions already moved into a merged category follow it to its target, or go back home when that is their own.
delete from public.transaction_category_overrides o using reorg_ids r
 where r.role='retire' and o.user_id=r.user_id and o.category_id=r.id and o.source_category_id=r.into_id;
update public.transaction_category_overrides o set category_id=r.into_id, updated_at=now() from reorg_ids r
 where r.role='retire' and r.into_id is not null and o.user_id=r.user_id and o.category_id=r.id;

-- Payments still waiting for review take the new category directly; confirmed ones keep their history.
update public.pending_purchase_splits s set category_id=r.into_id from reorg_ids r, public.pending_transactions p
 where r.role='retire' and r.into_id is not null and s.user_id=r.user_id and s.category_id=r.id
 and p.user_id=s.user_id and p.id=s.pending_id and p.status in ('pending_review','duplicate_suspected')
 -- A split already on the target stays as two lines rather than break the one-line-per-category key.
 and not exists(select 1 from public.pending_purchase_splits t where t.user_id=s.user_id and t.pending_id=s.pending_id and t.category_id=r.into_id);
update public.pending_transactions p set category_id=r.into_id from reorg_ids r
 where r.role='retire' and r.into_id is not null and p.user_id=r.user_id and p.category_id=r.id
 and p.status in ('pending_review','duplicate_suspected');

update public.categories c set is_active=false, updated_at=now() from reorg_ids r
 where r.role='retire' and c.user_id=r.user_id and c.id=r.id;
