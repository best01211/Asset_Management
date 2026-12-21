-- A notification of a payment that is already waiting or recorded comes in as a suspected duplicate of it.
-- The phone can send a payment again after the user typed it in by hand, for example when it held the
-- notification until its app was linked to a card, and the app's merchant wording rarely matches the hand-typed
-- one. So the same account and card, amount and minute are enough; the merchant is not compared.
-- As before otherwise (20261207091111_import_cards.sql).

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
     'reference_id',duplicate_of,'version',1,'automatic',true));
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

revoke all on function public.ingest_notification_event(text,text,timestamptz,jsonb) from public,anon;
grant execute on function public.ingest_notification_event(text,text,timestamptz,jsonb) to authenticated;
