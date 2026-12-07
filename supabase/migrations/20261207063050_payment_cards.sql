-- Cards are stored apart from accounts. A check card spends from an asset account, and one
-- account can carry several check cards. A credit card owns its liability account and shares
-- that account's id, so card statements, installments and benefit terms keep their references.
create table public.payment_cards (
 user_id uuid not null,
 id uuid not null default gen_random_uuid(),
 name text not null check (length(btrim(name)) between 1 and 100),
 kind text not null check (kind in ('check','credit')),
 account_id uuid not null,
 settlement_account_id uuid,
 active boolean not null default true,
 created_at timestamptz not null default now(),
 primary key(user_id,id),
 check ((kind='check' and settlement_account_id is null) or (kind='credit' and id=account_id)),
 foreign key(user_id,account_id) references public.financial_accounts(user_id,id),
 foreign key(user_id,settlement_account_id) references public.financial_accounts(user_id,id)
);
create index payment_cards_account on public.payment_cards(user_id,account_id);
alter table public.payment_cards enable row level security;
revoke all on public.payment_cards from public,anon,authenticated;
grant select on public.payment_cards to authenticated;
create policy payment_cards_owner on public.payment_cards for select to authenticated
 using (user_id=(select auth.uid()));

-- The card a confirmed purchase was paid with. Confirmed transactions are immutable, so the
-- card lives here and can be corrected among the cards of the same account.
create table public.transaction_cards (
 user_id uuid not null,
 transaction_id uuid not null,
 card_id uuid not null,
 updated_at timestamptz not null default now(),
 primary key(user_id,transaction_id),
 foreign key(user_id,transaction_id) references public.transactions(user_id,id),
 foreign key(user_id,card_id) references public.payment_cards(user_id,id)
);
create index transaction_cards_card on public.transaction_cards(user_id,card_id);
alter table public.transaction_cards enable row level security;
revoke all on public.transaction_cards from public,anon,authenticated;
grant select on public.transaction_cards to authenticated;
create policy transaction_cards_owner on public.transaction_cards for select to authenticated
 using (user_id=(select auth.uid()));

alter table public.pending_transactions add column card_id uuid,
 add foreign key(user_id,card_id) references public.payment_cards(user_id,id);

-- Credit cards for existing liability accounts, except loan accounts.
insert into public.payment_cards(user_id,id,name,kind,account_id,active)
select a.user_id,a.id,a.name,'credit',a.id,a.active from public.financial_accounts a
where a.kind='liability' and a.currency='KRW'
 and (not exists(select from public.loans l where l.user_id=a.user_id and l.account_id=a.id)
  or exists(select from public.card_benefit_terms t where t.user_id=a.user_id and t.card_id=a.id)
  or exists(select from public.card_benefit_performance p where p.user_id=a.user_id and p.card_id=a.id)
  or exists(select from public.card_statements s where s.user_id=a.user_id and s.card_id=a.id));

insert into public.transaction_cards(user_id,transaction_id,card_id)
select distinct on (t.user_id,t.id) t.user_id,t.id,c.id from public.transactions t
join public.ledger_entries e on e.user_id=t.user_id and e.transaction_id=t.id and e.side='credit'
join public.payment_cards c on c.user_id=e.user_id and c.account_id=e.account_id and c.kind='credit'
where t.kind='purchase_credit'
order by t.user_id,t.id,c.id;

alter table public.card_benefit_terms drop constraint card_benefit_terms_user_id_card_id_fkey,
 add constraint card_benefit_terms_user_id_card_id_fkey foreign key(user_id,card_id) references public.payment_cards(user_id,id);
alter table public.card_benefit_performance drop constraint card_benefit_performance_user_id_card_id_fkey,
 add constraint card_benefit_performance_user_id_card_id_fkey foreign key(user_id,card_id) references public.payment_cards(user_id,id);

-- Whether a card can pay from this account with this payment method.
create function private.card_fits(p_user uuid,p_card uuid,p_account uuid,p_method text) returns boolean
language sql stable set search_path='' as $$
 select exists(select from public.payment_cards c where c.user_id=p_user and c.id=p_card and c.active
  and c.account_id=p_account and c.kind=case p_method when 'credit_card' then 'credit' when 'debit_card' then 'check' end)
$$;

-- Keeps a draft's card consistent with its account. A credit card is the account itself, so it
-- is filled in. A check card is chosen by the user; it is cleared when the account changes.
create function private.pending_card() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.payment_method='cash' then new.card_id:=null; return new; end if;
 if new.card_id is not null and not private.card_fits(new.user_id,new.card_id,new.payment_account_id,new.payment_method) then
  if tg_op='UPDATE' and new.card_id is not distinct from old.card_id then new.card_id:=null;
  else raise exception 'CARD_ACCOUNT_MISMATCH' using errcode='22023'; end if;
 end if;
 if new.card_id is null and new.payment_method='credit_card' then
  select c.id into new.card_id from public.payment_cards c
  where c.user_id=new.user_id and c.account_id=new.payment_account_id and c.kind='credit' and c.active;
 end if;
 return new;
end;
$$;
create trigger pending_card before insert or update of payment_method,payment_account_id,card_id
 on public.pending_transactions for each row execute function private.pending_card();

create function private.confirmed_card() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.transaction_cards(user_id,transaction_id,card_id)
 values(new.user_id,new.confirmed_transaction_id,new.card_id) on conflict do nothing;
 return null;
end;
$$;
create trigger confirmed_card after update of status on public.pending_transactions for each row
 when (old.status<>'confirmed' and new.status='confirmed' and new.card_id is not null and new.confirmed_transaction_id is not null)
 execute function private.confirmed_card();

-- Creates or edits a card. A new credit card gets its own liability account with the card's
-- name; renaming or retiring a credit card does the same to that account.
create function public.save_payment_card(p jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); card uuid; card_name text; card_kind text; account uuid; settlement uuid; is_active boolean;
 old public.payment_cards%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p is null or jsonb_typeof(p)<>'object' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 card:=nullif(p->>'id','')::uuid; card_name:=btrim(p->>'name'); card_kind:=p->>'kind';
 account:=nullif(p->>'account_id','')::uuid; settlement:=nullif(p->>'settlement_account_id','')::uuid;
 is_active:=coalesce((p->>'active')::boolean,true);
 if card_name is null or length(card_name) not between 1 and 100 or card_kind is null or card_kind not in ('check','credit')
  or (card_kind='check' and (account is null or settlement is not null)) then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 if card_kind='check' and not exists(select from public.financial_accounts a where a.user_id=uid and a.id=account
  and a.kind='asset' and a.currency='KRW' and a.active) then raise exception 'CARD_ACCOUNT_NOT_FOUND' using errcode='P0002'; end if;
 if settlement is not null and not exists(select from public.financial_accounts a where a.user_id=uid and a.id=settlement
  and a.kind='asset' and a.currency='KRW' and a.active) then raise exception 'CARD_ACCOUNT_NOT_FOUND' using errcode='P0002'; end if;

 if card is null then
  if card_kind='credit' then
   insert into public.financial_accounts(user_id,name,kind,currency) values(uid,card_name,'liability','KRW') returning id into account;
   card:=account;
  end if;
  insert into public.payment_cards(user_id,id,name,kind,account_id,settlement_account_id,active)
  values(uid,coalesce(card,gen_random_uuid()),card_name,card_kind,account,settlement,is_active) returning id into card;
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(uid,'payment_card',card,'create',jsonb_build_object('name',card_name,'kind',card_kind,'account_id',account,'settlement_account_id',settlement));
  return card;
 end if;

 select * into old from public.payment_cards where user_id=uid and id=card for update;
 if not found then raise exception 'CARD_NOT_FOUND' using errcode='P0002'; end if;
 if old.kind<>card_kind then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if card_kind='credit' then account:=old.account_id; end if;
 if account<>old.account_id and exists(select from public.transaction_cards k where k.user_id=uid and k.card_id=card) then
  raise exception 'CARD_IN_USE' using errcode='P0001';
 end if;
 update public.payment_cards set name=card_name,account_id=account,settlement_account_id=settlement,active=is_active
 where user_id=uid and id=card;
 if card_kind='credit' then
  update public.financial_accounts set name=card_name,active=is_active where user_id=uid and id=card;
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'payment_card',card,'edit',jsonb_build_object('before',to_jsonb(old)-'user_id',
  'after',jsonb_build_object('name',card_name,'account_id',account,'settlement_account_id',settlement,'active',is_active)));
 return card;
end;
$$;

-- Records which card paid a confirmed purchase. Only cards of the purchase's own account fit.
create function public.set_transaction_card(p_transaction_id uuid,p_card_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); tx record;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_transaction_id is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select t.kind,e.account_id into tx from public.transactions t
 join public.ledger_entries e on e.user_id=t.user_id and e.transaction_id=t.id and e.side='credit'
 where t.user_id=uid and t.id=p_transaction_id and t.kind in ('purchase_credit','purchase_debit');
 if not found then raise exception 'CARD_PURCHASE_NOT_FOUND' using errcode='P0002'; end if;
 if p_card_id is null then
  if tx.kind='purchase_credit' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  delete from public.transaction_cards where user_id=uid and transaction_id=p_transaction_id;
  return;
 end if;
 if not private.card_fits(uid,p_card_id,tx.account_id,case tx.kind when 'purchase_credit' then 'credit_card' else 'debit_card' end) then
  raise exception 'CARD_ACCOUNT_MISMATCH' using errcode='22023';
 end if;
 insert into public.transaction_cards(user_id,transaction_id,card_id) values(uid,p_transaction_id,p_card_id)
 on conflict(user_id,transaction_id) do update set card_id=excluded.card_id,updated_at=now();
end;
$$;

revoke all on function private.card_fits(uuid,uuid,uuid,text),private.pending_card(),private.confirmed_card() from public,anon,authenticated;
revoke all on function public.save_payment_card(jsonb),public.set_transaction_card(uuid,uuid) from public,anon;
grant execute on function public.save_payment_card(jsonb),public.set_transaction_card(uuid,uuid) to authenticated;

-- Manual purchases may name a check card. The request hash stays the same when no card is given,
-- so earlier request ids replay as before.
drop function public.create_manual_pending_expense(text,bigint,timestamptz,text,uuid,uuid,uuid);
create function public.create_manual_pending_expense(
 p_merchant text,p_amount_minor bigint,p_occurred_at timestamptz,p_payment_method text,
 p_payment_account_id uuid,p_category_id uuid,p_request_id uuid,p_card_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 pending_id uuid;
 prior_hash bytea;
 request_hash bytea;
 candidate_status text;
 request jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_request_id is null or p_occurred_at is null or not isfinite(p_occurred_at)
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 request := jsonb_build_array(trim(p_merchant),p_amount_minor,
  extract(epoch from p_occurred_at),p_payment_method,p_payment_account_id,p_category_id);
 if p_card_id is not null then request := request || jsonb_build_array(p_card_id); end if;
 request_hash := sha256(convert_to(request::text,'UTF8'));
 perform pg_advisory_xact_lock(hashtextextended('manual_pending:' || uid::text || ':' || p_request_id::text,0));
 select id,manual_request_hash,status into pending_id,prior_hash,candidate_status from public.pending_transactions
 where user_id=uid and manual_request_id=p_request_id;
 if found then
  if prior_hash<>request_hash then raise exception 'MANUAL_REQUEST_CONFLICT' using errcode='23505'; end if;
  return jsonb_build_object('pending_transaction_id',pending_id,'status',candidate_status,'replayed',true);
 end if;
 if p_card_id is not null and p_payment_method<>'cash'
  and not private.card_fits(uid,p_card_id,p_payment_account_id,p_payment_method) then
  raise exception 'CARD_ACCOUNT_MISMATCH' using errcode='22023';
 end if;
 pending_id := public.create_pending_expense(p_merchant,p_amount_minor,p_occurred_at,p_payment_method,p_payment_account_id,p_category_id);
 update public.pending_transactions set manual_request_id=p_request_id,manual_request_hash=request_hash,
  card_id=case when p_payment_method='cash' then null else coalesce(p_card_id,card_id) end
 where user_id=uid and id=pending_id;
 return jsonb_build_object('pending_transaction_id',pending_id,'status','pending_review','replayed',false);
end;
$$;
revoke all on function public.create_manual_pending_expense(text,bigint,timestamptz,text,uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.create_manual_pending_expense(text,bigint,timestamptz,text,uuid,uuid,uuid,uuid) to authenticated;

-- Editing a draft also sets its card. No card means account payment for a check account; a
-- credit account always gets its own card.
drop function public.edit_pending_expense(uuid,integer,text,text,timestamptz,text,uuid,uuid);
create function public.edit_pending_expense(p_pending_id uuid, p_expected_version integer, p_merchant text, p_amount_minor text,
 p_occurred_at timestamptz, p_payment_method text, p_payment_account_id uuid, p_category_id uuid, p_card_id uuid default null)
 returns jsonb
 language plpgsql security definer set search_path to ''
as $$
declare
 uid uuid := auth.uid();
 draft public.pending_transactions%rowtype;
 merchant_name text := trim(p_merchant);
 parsed_amount bigint;
 next_version integer;
 card uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_pending_id is null or p_expected_version is null or p_expected_version<1
  or merchant_name is null or length(merchant_name) not between 1 and 200
  or p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]{0,18}$'
  or p_occurred_at is null or not isfinite(p_occurred_at)
  or p_payment_method is null or p_payment_method not in ('credit_card','debit_card','cash')
  or p_payment_account_id is null or p_category_id is null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 parsed_amount := p_amount_minor::bigint;

 select * into draft from public.pending_transactions
 where user_id=uid and id=p_pending_id for update;
 if not found then raise exception 'PENDING_NOT_FOUND' using errcode='P0002'; end if;
 if draft.status<>'pending_review' or draft.version<>p_expected_version then
  raise exception 'STALE_OR_NOT_REVIEWABLE' using errcode='P0001';
 end if;

 -- The original approval locks this same draft. Keep the payment account active through the edit.
 perform 1 from public.financial_accounts pay
 join public.categories cat on cat.user_id=pay.user_id and cat.id=p_category_id
 join public.financial_accounts expense on expense.user_id=cat.user_id and expense.id=cat.expense_account_id
 where pay.user_id=uid and pay.id=p_payment_account_id and pay.active
  and draft.currency='KRW' and pay.currency=draft.currency
  and expense.kind='expense' and expense.currency=draft.currency
  and pay.kind=case when p_payment_method='credit_card' then 'liability' else 'asset' end
 for share of pay;
 if not found then raise exception 'ACCOUNT_CATEGORY_MISMATCH' using errcode='22023'; end if;

 card := case when p_payment_method='cash' then null else p_card_id end;
 if card is not null and not private.card_fits(uid,card,p_payment_account_id,p_payment_method) then
  raise exception 'CARD_ACCOUNT_MISMATCH' using errcode='22023';
 end if;
 if card is null and p_payment_method='credit_card' then
  select c.id into card from public.payment_cards c
  where c.user_id=uid and c.account_id=p_payment_account_id and c.kind='credit' and c.active;
 end if;

 if (draft.merchant,draft.amount_minor,draft.occurred_at,draft.payment_method,draft.payment_account_id,draft.category_id,draft.card_id)
    is not distinct from (merchant_name,parsed_amount,p_occurred_at,p_payment_method,p_payment_account_id,p_category_id,card) then
  return jsonb_build_object('pending_transaction_id',draft.id,'status',draft.status,'version',draft.version);
 end if;

 -- Preserve the originally submitted candidate of legacy events before a manual edit.
 if draft.notification_event_id is not null then
  update public.notification_events set ingestion_candidate_hash=sha256(convert_to(jsonb_build_array(
   draft.merchant,draft.amount_minor,extract(epoch from draft.occurred_at),
   draft.payment_method,draft.payment_account_id,draft.category_id
  )::text,'UTF8'))
  where user_id=uid and id=draft.notification_event_id and ingestion_candidate_hash is null;
 end if;

 update public.pending_transactions
 set merchant=merchant_name,amount_minor=parsed_amount,occurred_at=p_occurred_at,payment_method=p_payment_method,
  payment_account_id=p_payment_account_id,category_id=p_category_id,card_id=card,version=version+1,updated_at=now()
 where user_id=uid and id=draft.id returning version into next_version;

 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'pending_transaction',draft.id,'edit',jsonb_build_object(
  'before',jsonb_build_object('version',draft.version,'merchant',draft.merchant,'amount_minor',draft.amount_minor::text,
   'occurred_at',draft.occurred_at,'payment_method',draft.payment_method,'payment_account_id',draft.payment_account_id,
   'category_id',draft.category_id,'card_id',draft.card_id),
  'after',jsonb_build_object('version',next_version,'merchant',merchant_name,'amount_minor',p_amount_minor,
   'occurred_at',p_occurred_at,'payment_method',p_payment_method,'payment_account_id',p_payment_account_id,
   'category_id',p_category_id,'card_id',card)));
 return jsonb_build_object('pending_transaction_id',draft.id,'status',draft.status,'version',next_version);
end;
$$;
revoke all on function public.edit_pending_expense(uuid,integer,text,text,timestamptz,text,uuid,uuid,uuid) from public,anon;
grant execute on function public.edit_pending_expense(uuid,integer,text,text,timestamptz,text,uuid,uuid,uuid) to authenticated;

-- Benefit terms, performance and the benefit workspace now work for check and credit cards.


create or replace function public.save_card_benefit_terms(p jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare
 uid uuid:=auth.uid();
 card uuid; request uuid; starts date; ends date; source_text text; fee bigint; fee_m smallint;
 excluded uuid[]; rule jsonb; tier jsonb; rules jsonb:='[]'; tiers jsonb:='[]';
 labels text[]:='{}'; label text; previous bigint:=-1; threshold bigint; cap bigint; rate integer;
 flat bigint; caps jsonb; item jsonb; no_installment boolean; no_overseas boolean;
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
 perform 1 from public.payment_cards a where a.user_id=uid and a.id=card and a.active for update;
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
   or jsonb_typeof(rule->'rate_bps') is distinct from 'number' or (rule->>'rate_bps') !~ '^(0|[1-9][0-9]{0,4})$'
   or (rule->>'rate_bps')::integer>10000
   or (rule->'exclude_installment' is not null and jsonb_typeof(rule->'exclude_installment') not in ('boolean','null'))
   or (rule->'exclude_overseas' is not null and jsonb_typeof(rule->'exclude_overseas') not in ('boolean','null'))
  then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
  labels:=labels||label;
  rate:=(rule->>'rate_bps')::integer;
  flat:=private.benefit_amount(rule,'flat',true);
  if (rate=0)<>(flat is not null) or flat=0 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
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
   'flat',flat::text,'tier_caps',caps,'exclude_installment',no_installment,'exclude_overseas',no_overseas));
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
 -- The legacy rate column needs 1..10000; flat-only terms keep 1 there and the legacy estimator refuses them.
 insert into public.card_benefit_terms(user_id,card_id,version,request_id,effective_from,effective_until,source,
  category_id,rate_bps,prior_spend_minor,monthly_cap_minor,rules,tiers,excluded_category_ids,annual_fee_minor,fee_month)
 values(uid,card,next_version,request,starts,ends,source_text,legacy_category,
  greatest((select max((r->>'rate_bps')::integer) from jsonb_array_elements(rules) r),1),
  (tiers#>>'{0,min_prior}')::bigint,(tiers#>>'{0,cap}')::bigint,rules,tiers,excluded,fee,fee_m);
 return next_version;
end;
$$;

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
  or coalesce((terms.rules#>>'{0,exclude_installment}')::boolean,false) or coalesce((terms.rules#>>'{0,exclude_overseas}')::boolean,false) then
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

create or replace function public.save_card_benefit_performance(p_card_id uuid,p_month date,p_amount_minor text,p_source text)
returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); old public.card_benefit_performance%rowtype; source_text text:=btrim(p_source);
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_card_id is null or p_month is null or p_month not between date '1900-01-01' and date '9998-12-01'
  or extract(day from p_month)<>1
  or (p_amount_minor is not null and (p_amount_minor !~ '^(0|[1-9][0-9]{0,14})$'
   or source_text is null or length(source_text) not between 1 and 200))
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.payment_cards a where a.user_id=uid and a.id=p_card_id;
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

create or replace function public.set_card_purchase_overseas(p_transaction_id uuid,p_overseas boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); marked boolean;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_transaction_id is null or p_overseas is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.transactions t
  join public.transaction_cards k on k.user_id=t.user_id and k.transaction_id=t.id
  where t.user_id=uid and t.id=p_transaction_id and t.kind in ('purchase_credit','purchase_debit') and t.currency='KRW';
 if not found then raise exception 'CARD_PURCHASE_NOT_FOUND' using errcode='P0002'; end if;
 perform pg_advisory_xact_lock(hashtextextended('card_overseas:'||uid::text||':'||p_transaction_id::text,0));
 marked:=exists(select from public.card_overseas_purchases o where o.user_id=uid and o.transaction_id=p_transaction_id);
 if marked=p_overseas then return p_overseas; end if;
 if p_overseas then
  insert into public.card_overseas_purchases(user_id,transaction_id) values(uid,p_transaction_id);
 else
  delete from public.card_overseas_purchases where user_id=uid and transaction_id=p_transaction_id;
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'card_purchase',p_transaction_id,case when p_overseas then 'mark_overseas' else 'unmark_overseas' end,'{}'::jsonb);
 return p_overseas;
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
    'effective_until',t.effective_until,'source',t.source,'annual_fee',t.annual_fee_minor::text,'fee_month',t.fee_month,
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
