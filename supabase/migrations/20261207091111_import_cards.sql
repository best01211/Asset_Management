-- Notifications and CSV rows can name the card. A check-card purchase without one gets the
-- only active check card of its account, so purchases from the phone keep their card.

create function private.sole_check_card(p_user uuid,p_account uuid) returns uuid
language sql stable set search_path='' as $$
 select (array_agg(c.id))[1] from public.payment_cards c
 where c.user_id=p_user and c.account_id=p_account and c.kind='check' and c.active
 having count(*)=1
$$;
revoke all on function private.sole_check_card(uuid,uuid) from public,anon,authenticated;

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


create or replace function public.import_pending_purchase_rows(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 batch_hash text;
 element record;
 row_data jsonb;
 request_id uuid;
 result jsonb;
 card uuid;
 imported jsonb := '[]'::jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if jsonb_array_length(p_rows) not between 1 and 100 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 batch_hash := encode(sha256(convert_to(p_rows::text,'UTF8')),'hex');

 for element in select value,ordinality from jsonb_array_elements(p_rows) with ordinality loop
  row_data := element.value;
  if jsonb_typeof(row_data) is distinct from 'object' or coalesce(length(btrim(row_data->>'merchant')),0) not between 1 and 200
   or coalesce(row_data->>'payment_method','') not in ('credit_card','debit_card','cash')
   or row_data->>'payment_account_id' is null or row_data->>'category_id' is null
   or coalesce(row_data->>'card_id','') !~ '^([0-9a-fA-F-]{36})?$'
   or coalesce(row_data->>'amount_minor','') !~ '^[1-9][0-9]{0,18}$'
   or coalesce(row_data->>'occurred_at','') !~
     '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
   raise exception 'CSV_ROW_REJECTED' using errcode='22023',detail=(element.ordinality+1)::text;
  end if;
  request_id := substr(encode(sha256(convert_to('csv:'||batch_hash||':'||element.ordinality::text,'UTF8')),'hex'),1,32)::uuid;
  card := nullif(row_data->>'card_id','')::uuid;
  begin
   result := public.create_manual_pending_expense(
    row_data->>'merchant',(row_data->>'amount_minor')::bigint,(row_data->>'occurred_at')::timestamptz,
    row_data->>'payment_method',(row_data->>'payment_account_id')::uuid,(row_data->>'category_id')::uuid,request_id,card);
  exception when data_exception then
   raise exception 'CSV_ROW_REJECTED' using errcode='22023',detail=(element.ordinality+1)::text;
  end;
  -- Without a card column value, a newly made check-card draft gets the only check card of its account.
  if card is null and row_data->>'payment_method'='debit_card' and not coalesce((result->>'replayed')::boolean,false) then
   update public.pending_transactions set card_id=private.sole_check_card(uid,(row_data->>'payment_account_id')::uuid)
   where user_id=uid and id=(result->>'pending_transaction_id')::uuid and card_id is null;
  end if;
  imported := imported||jsonb_build_array(result||jsonb_build_object('row',element.ordinality+1));
 end loop;
 return imported;
end;
$$;

revoke all on function public.ingest_notification_event(text,text,timestamptz,jsonb) from public,anon;
grant execute on function public.ingest_notification_event(text,text,timestamptz,jsonb) to authenticated;
revoke all on function public.import_pending_purchase_rows(jsonb) from public,anon;
grant execute on function public.import_pending_purchase_rows(jsonb) to authenticated;
