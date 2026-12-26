-- A check card payment is reported twice: by the card app as a purchase and by the bank app as a withdrawal. The card
-- app does not say which card paid, so the purchase comes in on the credit card the app is linked to. A withdrawal of
-- the same amount within a minute, from an account with one check card of the same issuer, tells it was that check
-- card: the waiting purchase moves to the check card and its account, and the withdrawal joins it instead of being
-- decided on its own. Either notification may come first.
-- Nothing is joined when more than one purchase or withdrawal could be the match, and a confirmed credit card purchase
-- is never changed: the withdrawal stays in review and names it.
-- Until the purchase is confirmed the joined withdrawal keeps waiting, because the ledger does not have it yet. It goes
-- back to review on its own when the purchase is left out, gets another amount or account, or is corrected.

alter table public.bank_movements
 add column purchase_pending_id uuid,
 add constraint bank_movements_purchase_pending_fkey foreign key (user_id,purchase_pending_id)
  references public.pending_transactions(user_id,id),
 add constraint bank_movements_purchase_pending_key unique (user_id,purchase_pending_id),
 add constraint bank_movements_purchase_check check (purchase_pending_id is null
  or (direction='out' and pair_id is null
   and (status='pending_review' or (status='confirmed' and resolution='expense'))));

-- The issuer in a card's name, such as 신한 in "HeyYoung 체크 (신한)".
create function private.card_issuer(p_name text) returns text
language sql immutable set search_path = '' as $$
 select nullif(replace(substring(p_name from '\(([^()]+)\)\s*$'),' ',''),'')
$$;

-- Joins a withdrawal waiting for review to the one purchase it paid, and returns that purchase's draft, or null.
-- The purchase is a check card purchase from the same account, waiting or confirmed; or, with p_convert, a waiting
-- credit card purchase from a notification, which moves to the account's check card. A payer the user chose is kept.
create function private.match_movement_purchase(p_user uuid,p_movement uuid,p_convert boolean) returns uuid
language plpgsql set search_path = '' as $$
declare
 m public.bank_movements%rowtype;
 p public.pending_transactions%rowtype;
 check_card uuid;
 issuer text;
 candidates uuid[];
 payer_edited boolean;
 late boolean;
begin
 select * into m from public.bank_movements
 where user_id=p_user and id=p_movement and status='pending_review' and direction='out'
  and pair_id is null and purchase_pending_id is null for update;
 -- A withdrawal to a card company pays a bill, not a purchase.
 if not found or (replace(m.counterparty,' ','') like '%카드%' and replace(m.counterparty,' ','') not like '%체크카드%') then
  return null;
 end if;
 check_card := private.sole_check_card(p_user,m.account_id);
 select private.card_issuer(c.name) into issuer from public.payment_cards c where c.user_id=p_user and c.id=check_card;

 select array_agg(d.id) into candidates from public.pending_transactions d
 where d.user_id=p_user and d.currency='KRW' and d.amount_minor=m.amount_minor and d.status in ('pending_review','confirmed')
  and d.occurred_at between m.occurred_at - interval '1 minute' and m.occurred_at + interval '1 minute'
  and ((d.payment_method='debit_card' and d.payment_account_id=m.account_id)
   or (d.payment_method='credit_card' and exists (select 1 from public.payment_cards c
    where c.user_id=p_user and c.id=d.card_id and private.card_issuer(c.name)=issuer)))
  and not exists (select 1 from public.purchase_reversals r where r.user_id=p_user and r.original_purchase_id=d.confirmed_transaction_id)
  and not exists (select 1 from public.bank_movements b where b.user_id=p_user
   and (b.purchase_pending_id=d.id or b.transaction_id=d.confirmed_transaction_id));
 if cardinality(candidates) is distinct from 1 then return null; end if;

 select * into p from public.pending_transactions where user_id=p_user and id=candidates[1] for update;
 -- The draft may have changed while its row was locked by another request.
 if p.status not in ('pending_review','confirmed') or p.amount_minor<>m.amount_minor
  or (p.payment_method='debit_card' and p.payment_account_id<>m.account_id) then return null; end if;
 -- Another withdrawal that could be this purchase's as well.
 if exists (select 1 from public.bank_movements b where b.user_id=p_user and b.id<>m.id and b.status='pending_review'
   and b.direction='out' and b.pair_id is null and b.purchase_pending_id is null and b.amount_minor=m.amount_minor
   and (b.account_id=m.account_id or p.payment_method='credit_card')
   and b.occurred_at between p.occurred_at - interval '1 minute' and p.occurred_at + interval '1 minute') then
  return null;
 end if;

 select coalesce(bool_or(l.details#>'{before,payment_account_id}' is distinct from l.details#>'{after,payment_account_id}'
    or l.details#>'{before,card_id}' is distinct from l.details#>'{after,card_id}'),false),
  -- The card app may show the next minute. The reported balance is compared with the ledger at the bank's minute, so
  -- an unedited purchase from a notification takes the bank's time then.
  count(*)=0 and p.status='pending_review' and p.notification_event_id is not null
   and p.occurred_at>=date_trunc('minute',m.occurred_at)+interval '1 minute'
 into payer_edited,late
 from public.audit_logs l where l.user_id=p_user and l.entity_type='pending_transaction' and l.entity_id=p.id and l.action='edit';
 if p.payment_method<>'debit_card' and (not p_convert or p.payment_method<>'credit_card' or p.status<>'pending_review'
   or p.notification_event_id is null or payer_edited) then return null; end if;

 if p.payment_method<>'debit_card' or late then
  -- Keep what the notification first said, so that sending it again is still recognized.
  update public.notification_events set ingestion_candidate_hash=sha256(convert_to(jsonb_build_array(
    p.merchant,p.amount_minor,extract(epoch from p.occurred_at),p.payment_method,p.payment_account_id,p.category_id
   )::text,'UTF8'))
  where user_id=p_user and id=p.notification_event_id and ingestion_candidate_hash is null;
  update public.pending_transactions set payment_method='debit_card',payment_account_id=m.account_id,
   card_id=case p.payment_method when 'debit_card' then card_id else check_card end,
   occurred_at=case when late then m.occurred_at else occurred_at end,version=version+1,updated_at=now()
  where user_id=p_user and id=p.id;
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(p_user,'pending_transaction',p.id,'check_card_match',jsonb_build_object('bank_movement_id',m.id,
   'before',jsonb_build_object('version',p.version,'payment_method',p.payment_method,
    'payment_account_id',p.payment_account_id,'card_id',p.card_id,'occurred_at',p.occurred_at),
   'after',jsonb_build_object('version',p.version+1,'payment_method','debit_card',
    'payment_account_id',m.account_id,'card_id',case p.payment_method when 'debit_card' then p.card_id else check_card end,
    'occurred_at',case when late then m.occurred_at else p.occurred_at end)));
 end if;

 update public.bank_movements set purchase_pending_id=p.id,
  status=case p.status when 'confirmed' then 'confirmed' else status end,
  resolution=case p.status when 'confirmed' then 'expense' end,
  transaction_id=p.confirmed_transaction_id,version=version+1,updated_at=now()
 where user_id=p_user and id=m.id;
 return p.id;
end;
$$;

-- The same from the purchase's side: joins the waiting withdrawal that paid it. Returns the withdrawal, or null.
create function private.match_purchase_movement(p_user uuid,p_pending uuid,p_convert boolean) returns uuid
language plpgsql set search_path = '' as $$
declare movement uuid;
begin
 for movement in
  select b.id from public.pending_transactions d join public.bank_movements b on b.user_id=d.user_id
   and b.amount_minor=d.amount_minor and b.direction='out' and b.status='pending_review'
   and b.pair_id is null and b.purchase_pending_id is null
   and b.occurred_at between d.occurred_at - interval '1 minute' and d.occurred_at + interval '1 minute'
  where d.user_id=p_user and d.id=p_pending order by b.created_at,b.id
 loop
  if private.match_movement_purchase(p_user,movement,p_convert) is not distinct from p_pending then return movement; end if;
 end loop;
 return null;
end;
$$;

-- Keeps a withdrawal in step with the purchase it joined, whichever way the purchase changes.
create function private.purchase_movement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare movement uuid;
begin
 select b.id into movement from public.bank_movements b
 where b.user_id=new.user_id and b.purchase_pending_id=new.id and b.status='pending_review';
 if found then
  if new.status='confirmed' then
   update public.bank_movements set status='confirmed',resolution='expense',transaction_id=new.confirmed_transaction_id,
    version=version+1,updated_at=now()
   where user_id=new.user_id and id=movement;
  elsif new.status='dismissed' or new.amount_minor<>old.amount_minor or new.payment_account_id<>old.payment_account_id then
   -- The money did leave the account, so the withdrawal waits for its own decision again.
   update public.bank_movements set purchase_pending_id=null,version=version+1,updated_at=now()
   where user_id=new.user_id and id=movement;
   perform private.match_movement_purchase(new.user_id,movement,false);
  end if;
 elsif new.status='confirmed' and old.status<>'confirmed' and new.payment_method='debit_card' then
  -- A check card purchase entered by hand takes the withdrawal still waiting for it.
  perform private.match_purchase_movement(new.user_id,new.id,false);
 end if;
 return null;
end;
$$;
create trigger purchase_movement after update of status,amount_minor,payment_account_id on public.pending_transactions
 for each row execute function private.purchase_movement();

-- A corrected purchase gives its withdrawal back to review, and no longer stands in the way of the purchase that
-- replaced it. This runs at the end of the transaction: moving a purchase to another time also corrects it, and by
-- then the withdrawal follows the moved purchase.
create function private.reversed_purchase_movement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare movement uuid;
begin
 update public.bank_movements set status='pending_review',resolution=null,transaction_id=null,purchase_pending_id=null,
  version=version+1,updated_at=now()
 where user_id=new.user_id and transaction_id=new.original_purchase_id and purchase_pending_id is not null;
 for movement in
  select b.id from public.transactions t join public.bank_movements b on b.user_id=t.user_id
   and b.amount_minor=t.amount_minor and b.direction='out' and b.status='pending_review'
   and b.pair_id is null and b.purchase_pending_id is null
   and b.occurred_at between t.occurred_at - interval '1 minute' and t.occurred_at + interval '1 minute'
  where t.user_id=new.user_id and t.id=new.original_purchase_id order by b.created_at,b.id
 loop
  perform private.match_movement_purchase(new.user_id,movement,false);
 end loop;
 return null;
end;
$$;
create constraint trigger reversed_purchase_movement after insert on public.purchase_reversals
 deferrable initially deferred for each row execute function private.reversed_purchase_movement();

revoke all on function private.card_issuer(text),private.match_movement_purchase(uuid,uuid,boolean),
 private.match_purchase_movement(uuid,uuid,boolean),private.purchase_movement(),private.reversed_purchase_movement()
 from public,anon,authenticated;

-- As before (20261225101527_flag_same_minute_duplicates.sql), and joins a withdrawal that came first.
create or replace function public.ingest_notification_event(
 p_device_event_id text,p_source_package text,p_received_at timestamptz,p_extraction jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 event_row public.notification_events%rowtype;
 candidate public.pending_transactions%rowtype;
 parse_status text := p_extraction->>'status';
 failure text;
 merchant_name text;
 amount_minor bigint;
 occurred_at timestamptz;
 method text;
 payment_account uuid;
 category uuid;
 submitted_hash bytea;
 stored_hash bytea;
 candidate_id uuid;
 chosen_card uuid;
 duplicate_of uuid;
 paid_minor bigint;
 paid_minute timestamptz;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if coalesce(length(p_device_event_id),0) not between 1 and 200
  or trim(p_device_event_id)='' or p_source_package is null
  or length(p_source_package)>200 or p_source_package !~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
  or p_received_at is null or not isfinite(p_received_at)
  or jsonb_typeof(p_extraction) is distinct from 'object' then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;

 if parse_status='failed' then
  failure := p_extraction->>'error_code';
  if failure is null or failure not in ('unrecognized_format','missing_fields','ambiguous_payment')
   or p_extraction - array['status','error_code'] <> '{}'::jsonb then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
 elsif parse_status='parsed' then
  if p_extraction - array['status','merchant','amount_minor','occurred_at','payment_method','payment_account_id','category_id','card_id'] <> '{}'::jsonb
   or jsonb_typeof(p_extraction->'merchant') is distinct from 'string'
   or jsonb_typeof(p_extraction->'amount_minor') is distinct from 'number'
   or jsonb_typeof(p_extraction->'occurred_at') is distinct from 'string'
   or jsonb_typeof(p_extraction->'payment_account_id') is distinct from 'string'
   or jsonb_typeof(p_extraction->'category_id') is distinct from 'string'
   or jsonb_typeof(coalesce(p_extraction->'card_id','null'::jsonb)) not in ('string','null') then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  merchant_name := trim(p_extraction->>'merchant');
  method := p_extraction->>'payment_method';
  if length(merchant_name) not between 1 and 200 or method is null
   or method not in ('credit_card','debit_card','cash')
   or (p_extraction->>'amount_minor') !~ '^[0-9]{1,16}$'
   or (p_extraction->>'occurred_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  amount_minor := (p_extraction->>'amount_minor')::bigint;
  occurred_at := (p_extraction->>'occurred_at')::timestamptz;
  payment_account := (p_extraction->>'payment_account_id')::uuid;
  category := (p_extraction->>'category_id')::uuid;
  chosen_card := nullif(p_extraction->>'card_id','')::uuid;
  if amount_minor not between 1 and 9007199254740991 then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  -- A chosen card joins the hash only when given, so retries without a card keep their old hash.
  submitted_hash := sha256(convert_to((jsonb_build_array(
   merchant_name,amount_minor,extract(epoch from occurred_at),method,payment_account,category
  )||case when chosen_card is null then '[]'::jsonb else jsonb_build_array(chosen_card) end)::text,'UTF8'));
 else
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;

 -- The bank app reports a check card payment within a second of the card app. Taking both one at a time lets the
 -- later one see the earlier one, whichever comes first.
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));

 -- The source package and initial receipt time describe the same OS event on every retry.
 insert into public.notification_events(user_id,device_event_id,source_package,received_at)
 values(uid,p_device_event_id,p_source_package,p_received_at)
 on conflict (user_id,device_event_id) do nothing;
 select * into strict event_row from public.notification_events
 where user_id=uid and device_event_id=p_device_event_id for no key update;
 if event_row.source_package<>p_source_package or event_row.received_at<>p_received_at then
  raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
 end if;

 select * into candidate from public.pending_transactions
 where user_id=uid and notification_event_id=event_row.id;
 if found then
  if parse_status='parsed' then
   stored_hash := coalesce(event_row.ingestion_candidate_hash,sha256(convert_to(jsonb_build_array(
    candidate.merchant,candidate.amount_minor,extract(epoch from candidate.occurred_at),
    candidate.payment_method,candidate.payment_account_id,candidate.category_id
   )::text,'UTF8')));
   if stored_hash<>submitted_hash then
    raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
   end if;
   if event_row.ingestion_candidate_hash is null then
    update public.notification_events set ingestion_candidate_hash=stored_hash,parse_error_code=null
    where user_id=uid and id=event_row.id;
   end if;
  end if;
  return jsonb_build_object('event_id',event_row.id,'status','candidate_ready',
   'pending_transaction_id',candidate.id,'error_code',null);
 end if;

 if parse_status='parsed' then
  begin
   candidate_id := public.create_pending_expense(
    merchant_name,amount_minor,occurred_at,method,payment_account,category,event_row.id);
  exception when invalid_parameter_value then
   if sqlerrm <> 'ACCOUNT_CATEGORY_MISMATCH' then raise; end if;
   failure := 'account_category_mismatch';
  end;
  -- The chosen card, or else the only check card of the account. A card_id of null means paid
  -- without a card. A card that does not fit raises CARD_ACCOUNT_MISMATCH.
  if candidate_id is not null then
   chosen_card := coalesce(chosen_card,case when method='debit_card' and not p_extraction ? 'card_id'
    then private.sole_check_card(uid,payment_account) end);
   if chosen_card is not null then
    update public.pending_transactions set card_id=chosen_card where user_id=uid and id=candidate_id and card_id is null;
   end if;
   -- A withdrawal of this payment may already be waiting: then it was paid with the check card, and the draft is
   -- compared with other payments as such. The submitted hash above stays that of the notification.
   if private.match_purchase_movement(uid,candidate_id,true) is not null then
    select p.payment_account_id,p.card_id,p.occurred_at into payment_account,chosen_card,occurred_at
    from public.pending_transactions p where p.user_id=uid and p.id=candidate_id;
   end if;
   -- The same payment already waiting or recorded: same account, same card when both name one, same amount and
   -- the same minute. The merchant may be worded differently, so it is not compared. The new draft starts as a
   -- suspected duplicate of it, for the user to keep or leave out.
   paid_minor := amount_minor;
   paid_minute := date_trunc('minute',occurred_at);
   select p.id into duplicate_of from public.pending_transactions p
   where p.user_id=uid and p.id<>candidate_id and p.status in ('pending_review','confirmed')
    and p.currency='KRW' and p.amount_minor=paid_minor and p.payment_account_id=payment_account
    and (p.card_id is null or chosen_card is null or p.card_id=chosen_card)
    and p.occurred_at>=paid_minute and p.occurred_at<paid_minute+interval '1 minute'
   order by p.status='confirmed' desc,p.created_at,p.id
   limit 1;
   if duplicate_of is not null then
    update public.pending_transactions set status='duplicate_suspected',duplicate_of_pending_id=duplicate_of
    where user_id=uid and id=candidate_id;
    insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
    values(uid,'pending_transaction',candidate_id,'duplicate_flag',jsonb_build_object(
     'previous_status','pending_review','status','duplicate_suspected','previous_reference_id',null,
     'reference_id',duplicate_of,'version',(select p.version from public.pending_transactions p where p.user_id=uid and p.id=candidate_id),
     'automatic',true));
   end if;
  end if;
 end if;

 update public.notification_events
 set parse_error_code=failure,
     ingestion_candidate_hash=case when candidate_id is not null then submitted_hash end
 where user_id=uid and id=event_row.id;

 return jsonb_build_object('event_id',event_row.id,
  'status',case when candidate_id is null then 'parse_failed' else 'candidate_ready' end,
  'pending_transaction_id',candidate_id,'error_code',failure);
end;
$$;

-- As before (20261220040754_card_payment_bank_movements.sql), and joins the purchase the withdrawal paid.
create or replace function public.ingest_bank_movement(
 p_device_event_id text,p_source_package text,p_received_at timestamptz,p_account_id uuid,
 p_direction text,p_amount_minor bigint,p_occurred_at timestamptz,p_counterparty text default null,
 p_balance_minor bigint default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 event_row public.notification_events%rowtype;
 movement public.bank_movements%rowtype;
 party text := nullif(left(trim(p_counterparty),100),'');
 partner uuid;
 transfer uuid;
 card uuid;
 payment uuid;
 purchase uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if coalesce(length(p_device_event_id),0) not between 1 and 200 or trim(p_device_event_id)=''
  or p_source_package is null or length(p_source_package)>200
  or p_source_package !~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
  or p_received_at is null or not isfinite(p_received_at)
  or p_account_id is null or p_direction is null or p_direction not in ('in','out')
  or p_amount_minor is null or p_amount_minor not between 1 and 9007199254740991
  or p_occurred_at is null or not isfinite(p_occurred_at)
  or p_balance_minor not between -9007199254740991 and 9007199254740991 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform 1 from public.financial_accounts a
 where a.user_id=uid and a.id=p_account_id and a.kind='asset' and a.currency='KRW' and a.active;
 if not found then raise exception 'BANK_ACCOUNT_INVALID' using errcode='22023'; end if;

 -- Pairing reads the user's other movements, so their movements are taken one at a time.
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));

 -- The source package and first receipt time describe the same OS event on every retry.
 insert into public.notification_events(user_id,device_event_id,source_package,received_at)
 values(uid,p_device_event_id,p_source_package,p_received_at)
 on conflict (user_id,device_event_id) do nothing;
 select * into strict event_row from public.notification_events
 where user_id=uid and device_event_id=p_device_event_id for no key update;
 if event_row.source_package<>p_source_package or event_row.received_at<>p_received_at
  or exists (select 1 from public.pending_transactions p where p.user_id=uid and p.notification_event_id=event_row.id) then
  raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
 end if;

 select * into movement from public.bank_movements where user_id=uid and notification_event_id=event_row.id;
 if found then
  if movement.account_id<>p_account_id or movement.direction<>p_direction or movement.amount_minor<>p_amount_minor
   or movement.occurred_at<>p_occurred_at or movement.counterparty is distinct from party
   or movement.balance_minor is distinct from p_balance_minor then
   raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
   'bank_movement_id',movement.id,'pair_id',movement.pair_id,'replayed',true,
   'attached_transaction_id',case when movement.status='confirmed' and movement.resolution='transfer' then movement.transaction_id end,
   'card_payment_transaction_id',case when movement.status='confirmed' and movement.resolution='card_payment' then movement.transaction_id end,
   'purchase_pending_id',movement.purchase_pending_id);
 end if;

 insert into public.bank_movements(user_id,notification_event_id,account_id,direction,amount_minor,occurred_at,counterparty,balance_minor)
 values(uid,event_row.id,p_account_id,p_direction,p_amount_minor,p_occurred_at,party,p_balance_minor)
 returning * into movement;
 update public.notification_events set parse_error_code=null where user_id=uid and id=event_row.id;

 -- A card bill paid from this account is recorded as that card's payment, not paired or left for review.
 if p_direction='out' and party is not null then
  card := private.card_for_bank_movement(uid,p_account_id,party);
  if card is not null then
   payment := private.record_card_payment_movement(uid,movement.id,card);
   return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
    'bank_movement_id',movement.id,'pair_id',null,'replayed',false,'attached_transaction_id',null,
    'card_payment_transaction_id',payment,'purchase_pending_id',null);
  end if;
 end if;

 -- The closest opposite movement of the same amount on another of the user's accounts.
 select m.id into partner from public.bank_movements m
 where m.user_id=uid and m.status='pending_review' and m.pair_id is null and m.purchase_pending_id is null and m.id<>movement.id
  and m.direction<>p_direction and m.account_id<>p_account_id and m.amount_minor=p_amount_minor
  and m.occurred_at between p_occurred_at - interval '10 minutes' and p_occurred_at + interval '10 minutes'
 order by abs(extract(epoch from m.occurred_at - p_occurred_at)),m.created_at
 limit 1;
 if partner is not null then
  update public.bank_movements set pair_id=case when id=movement.id then partner else movement.id end,updated_at=now()
  where user_id=uid and id in (movement.id,partner);
 else
  -- The other side may already be recorded as a transfer: then this movement is part of it, not a new one.
  transfer := private.attach_bank_movement(uid,movement.id);
  if transfer is not null then
   select pair_id into partner from public.bank_movements where user_id=uid and id=movement.id;
  else
   -- Not a transfer: it may be the check card payment a card app reports too.
   purchase := private.match_movement_purchase(uid,movement.id,true);
  end if;
 end if;
 return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
  'bank_movement_id',movement.id,'pair_id',partner,'replayed',false,'attached_transaction_id',transfer,
  'card_payment_transaction_id',null,'purchase_pending_id',purchase);
end;
$$;

-- As before, except that a withdrawal joined to a purchase is not decided on its own.
create or replace function public.resolve_bank_movement(
 p_id uuid,p_expected_version integer,p_action text,p_category_id uuid default null,p_other_account_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 m public.bank_movements%rowtype;
 partner public.bank_movements%rowtype;
 source uuid;
 target uuid;
 at timestamptz;
 request uuid;
 result jsonb;
 txid uuid;
 waiting uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null or p_expected_version is null or p_action is null
  or p_action not in ('transfer','expense','income','card_payment','dismiss') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));
 select * into m from public.bank_movements where user_id=uid and id=p_id for update;
 if not found then raise exception 'BANK_MOVEMENT_NOT_FOUND' using errcode='P0002'; end if;
 -- A withdrawal joined to a purchase is decided with that purchase.
 if m.status<>'pending_review' or m.version<>p_expected_version or m.purchase_pending_id is not null then
  raise exception 'STALE_OR_NOT_REVIEWABLE' using errcode='P0001';
 end if;
 if m.pair_id is not null then
  select * into strict partner from public.bank_movements where user_id=uid and id=m.pair_id for update;
 end if;

 if p_action='card_payment' then
  if p_category_id is not null or p_other_account_id is null or m.direction<>'out' then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  perform 1 from public.financial_accounts a
  where a.user_id=uid and a.id=p_other_account_id and a.kind='liability' and a.active and a.currency='KRW';
  if not found then raise exception 'MOVEMENT_ACCOUNT_MISMATCH' using errcode='22023'; end if;
  if partner.id is not null then
   update public.bank_movements set pair_id=null,version=version+1,updated_at=now() where user_id=uid and id=partner.id;
   update public.bank_movements set pair_id=null where user_id=uid and id=m.id;
  end if;
  txid := private.record_card_payment_movement(uid,m.id,p_other_account_id);
  return jsonb_build_object('status','confirmed','resolution','card_payment','transaction_id',txid);
 end if;

 if p_action='transfer' then
  if p_category_id is not null or (partner.id is null)=(p_other_account_id is null) then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  if partner.id is not null then
   source := case m.direction when 'out' then m.account_id else partner.account_id end;
   target := case m.direction when 'out' then partner.account_id else m.account_id end;
   at := least(m.occurred_at,partner.occurred_at);
   request := case m.direction when 'out' then m.id else partner.id end;
  else
   source := case m.direction when 'out' then m.account_id else p_other_account_id end;
   target := case m.direction when 'out' then p_other_account_id else m.account_id end;
   at := m.occurred_at;
   request := m.id;
  end if;
  result := public.post_account_movement('own_transfer',m.amount_minor::text,least(at,statement_timestamp()),
   request,source,target,null);
 elsif p_action in ('expense','income') then
  if p_category_id is null or p_other_account_id is not null
   or m.direction<>(case p_action when 'expense' then 'out' else 'in' end) then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  if p_action='expense' then
   result := public.create_manual_pending_expense(coalesce(m.counterparty,'계좌 출금'),m.amount_minor,m.occurred_at,
    'cash',m.account_id,p_category_id,m.id,null);
   result := public.approve_pending_expense((result->>'pending_transaction_id')::uuid,1,m.id);
  else
   result := public.record_income(jsonb_build_object('request_id',m.id,'category_id',p_category_id,
    'account_id',m.account_id,'amount_minor',m.amount_minor::text,
    'received_at',least(m.occurred_at,statement_timestamp()),'payer',coalesce(m.counterparty,''),'memo',''));
  end if;
 elsif p_category_id is not null or p_other_account_id is not null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 txid := (result->>'transaction_id')::uuid;

 -- Deciding one side of a pair as anything but a transfer leaves the other side to be decided on its own.
 if partner.id is not null and p_action<>'transfer' then
  update public.bank_movements set pair_id=null,version=version+1,updated_at=now() where user_id=uid and id=partner.id;
 end if;
 update public.bank_movements
 set status=case when p_action='dismiss' then 'dismissed' else 'confirmed' end,
     resolution=case when p_action='dismiss' then null else p_action end,
     transaction_id=txid,
     pair_id=case when p_action='transfer' then pair_id end,
     version=version+1,updated_at=now()
 where user_id=uid and (id=m.id or (p_action='transfer' and id=partner.id));

 -- A single movement recorded as a transfer: the other side, if it is already waiting, joins the same transfer.
 if p_action='transfer' and partner.id is null then
  select b.id into waiting from public.bank_movements b
  where b.user_id=uid and b.status='pending_review' and b.pair_id is null and b.purchase_pending_id is null
   and b.direction<>m.direction
   and b.account_id=p_other_account_id and b.amount_minor=m.amount_minor
   and b.occurred_at between m.occurred_at - interval '10 minutes' and m.occurred_at + interval '10 minutes'
  order by abs(extract(epoch from b.occurred_at - m.occurred_at)),b.created_at
  limit 1;
  if waiting is not null then perform private.attach_bank_movement(uid,waiting); end if;
 end if;
 return jsonb_build_object('status',case when p_action='dismiss' then 'dismissed' else 'confirmed' end,
  'resolution',nullif(p_action,'dismiss'),'transaction_id',txid);
end;
$$;

-- Movements waiting for the user's decision, without the withdrawals that joined a purchase.
-- card_purchase_id: a purchase already on the same account that looks like this withdrawal.
-- credit_purchase_*: a purchase recorded on a credit card of the same issuer as the account's check card, with the same
-- amount within a minute. It was probably paid with the check card, which only the user can correct.
drop function public.list_bank_movements(integer);
create function public.list_bank_movements(p_limit integer default 100) returns table (
 id uuid,account_id uuid,account_name text,direction text,amount_minor bigint,occurred_at timestamptz,
 counterparty text,pair_id uuid,version integer,card_purchase_id uuid,
 credit_purchase_id uuid,credit_purchase_status text,credit_purchase_transaction_id uuid)
language sql stable set search_path = '' as $$
 select m.id,m.account_id,a.name,m.direction,m.amount_minor,m.occurred_at,m.counterparty,m.pair_id,m.version,
  own.id,credit.id,credit.status,credit.confirmed_transaction_id
 from public.bank_movements m
 join public.financial_accounts a on a.user_id=m.user_id and a.id=m.account_id
 left join lateral (
  select p.id from public.pending_transactions p
  where m.direction='out' and m.pair_id is null and p.user_id=m.user_id and p.payment_account_id=m.account_id
   and p.amount_minor=m.amount_minor and p.status<>'dismissed'
   and p.occurred_at between m.occurred_at - interval '10 minutes' and m.occurred_at + interval '10 minutes'
   and not exists (select 1 from public.purchase_reversals r where r.user_id=p.user_id and r.original_purchase_id=p.confirmed_transaction_id)
   and not exists (select 1 from public.bank_movements b where b.user_id=p.user_id and b.purchase_pending_id=p.id)
  order by abs(extract(epoch from p.occurred_at - m.occurred_at)) limit 1
 ) own on true
 left join lateral (
  select p.id,p.status,p.confirmed_transaction_id from public.pending_transactions p
  join public.payment_cards c on c.user_id=p.user_id and c.id=p.card_id and c.kind='credit'
  where own.id is null and m.direction='out' and m.pair_id is null and p.user_id=m.user_id
   and p.payment_method='credit_card' and p.amount_minor=m.amount_minor and p.status in ('pending_review','confirmed')
   and p.occurred_at between m.occurred_at - interval '1 minute' and m.occurred_at + interval '1 minute'
   and exists (select 1 from public.payment_cards k where k.user_id=m.user_id and k.account_id=m.account_id
    and k.kind='check' and k.active
    and substring(k.name from '\(([^()]+)\)\s*$')=substring(c.name from '\(([^()]+)\)\s*$'))
   and not exists (select 1 from public.purchase_reversals r where r.user_id=p.user_id and r.original_purchase_id=p.confirmed_transaction_id)
  order by p.status='confirmed' desc,abs(extract(epoch from p.occurred_at - m.occurred_at)),p.id limit 1
 ) credit on true
 where m.user_id=(select auth.uid()) and m.status='pending_review' and m.purchase_pending_id is null
 order by m.occurred_at desc,m.id
 limit least(greatest(coalesce(p_limit,100),1),200);
$$;
revoke all on function public.list_bank_movements(integer) from public,anon;
grant execute on function public.list_bank_movements(integer) to authenticated;
