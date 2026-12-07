begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','45454545-0000-4000-8000-000000000001',true);
do $$
declare
 owner_id uuid := auth.uid();
 bank uuid; solo uuid; expense uuid; category uuid;
 check_a uuid; check_b uuid; solo_card uuid;
 result jsonb; rows jsonb; failed text; n integer := 0;
 function_card uuid;
begin
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Import bank','asset') returning id into bank;
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Import solo','asset') returning id into solo;
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Import expense','expense') returning id into expense;
 insert into public.categories(user_id,name,expense_account_id) values(owner_id,'Import category',expense) returning id into category;
 check_a := public.save_payment_card(jsonb_build_object('name','Import A','kind','check','account_id',bank));
 solo_card := public.save_payment_card(jsonb_build_object('name','Import solo card','kind','check','account_id',solo));

 -- A notification without a card gets the only check card of its account, and a retry keeps its hash.
 result := public.ingest_notification_event('import-1','com.test.bank',now(),jsonb_build_object('status','parsed','merchant','Shop',
  'amount_minor',1000,'occurred_at',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'payment_method','debit_card','payment_account_id',bank,'category_id',category));
 if result->>'status'<>'candidate_ready' then raise exception 'INGEST %',result; end if;
 select card_id into function_card from public.pending_transactions where id=(result->>'pending_transaction_id')::uuid;
 if function_card is distinct from check_a then raise exception 'SOLE_CARD %',function_card; end if;

 -- A card_id of null means paid from the account without a card.
 result := public.ingest_notification_event('import-0','com.test.bank',now(),jsonb_build_object('status','parsed','merchant','Shop',
  'amount_minor',500,'occurred_at','2026-12-01T10:00:00+09:00','payment_method','debit_card','payment_account_id',bank,
  'category_id',category,'card_id',null));
 if (select card_id from public.pending_transactions where id=(result->>'pending_transaction_id')::uuid) is not null then raise exception 'EXPLICIT_NONE'; end if;

 -- With two check cards on the account nothing is guessed, and a named card is kept.
 check_b := public.save_payment_card(jsonb_build_object('name','Import B','kind','check','account_id',bank));
 result := public.ingest_notification_event('import-2','com.test.bank',now(),jsonb_build_object('status','parsed','merchant','Shop',
  'amount_minor',2000,'occurred_at','2026-12-01T10:00:00+09:00','payment_method','debit_card','payment_account_id',bank,'category_id',category));
 if (select card_id from public.pending_transactions where id=(result->>'pending_transaction_id')::uuid) is not null then raise exception 'GUESSED'; end if;
 result := public.ingest_notification_event('import-3','com.test.bank',now(),jsonb_build_object('status','parsed','merchant','Shop',
  'amount_minor',3000,'occurred_at','2026-12-01T10:00:00+09:00','payment_method','debit_card','payment_account_id',bank,
  'category_id',category,'card_id',check_b));
 if (select card_id from public.pending_transactions where id=(result->>'pending_transaction_id')::uuid) is distinct from check_b then raise exception 'NAMED'; end if;
 result := public.ingest_notification_event('import-3','com.test.bank',(select received_at from public.notification_events where device_event_id='import-3'),
  jsonb_build_object('status','parsed','merchant','Shop','amount_minor',3000,'occurred_at','2026-12-01T10:00:00+09:00',
  'payment_method','debit_card','payment_account_id',bank,'category_id',category,'card_id',check_b));
 if result->>'status'<>'candidate_ready' then raise exception 'RETRY %',result; end if;

 -- A card of another account is refused.
 begin
  perform public.ingest_notification_event('import-4','com.test.bank',now(),jsonb_build_object('status','parsed','merchant','Shop',
   'amount_minor',4000,'occurred_at','2026-12-01T10:00:00+09:00','payment_method','debit_card','payment_account_id',bank,
   'category_id',category,'card_id',solo_card));
 exception when others then failed := sqlerrm; end;
 if failed is distinct from 'CARD_ACCOUNT_MISMATCH' then raise exception 'OTHER_ACCOUNT %',failed; end if;

 -- CSV rows: a named card, no guess for two cards, the only card of a one-card account.
 rows := jsonb_build_array(
  jsonb_build_object('merchant','Csv B','amount_minor','100','occurred_at','2026-12-02T10:00:00+09:00','payment_method','debit_card',
   'payment_account_id',bank,'category_id',category,'card_id',check_b),
  jsonb_build_object('merchant','Csv none','amount_minor','200','occurred_at','2026-12-02T10:00:00+09:00','payment_method','debit_card',
   'payment_account_id',bank,'category_id',category),
  jsonb_build_object('merchant','Csv solo','amount_minor','300','occurred_at','2026-12-02T10:00:00+09:00','payment_method','debit_card',
   'payment_account_id',solo,'category_id',category));
 result := public.import_pending_purchase_rows(rows);
 if (select card_id from public.pending_transactions where id=(result->0->>'pending_transaction_id')::uuid) is distinct from check_b then raise exception 'CSV_NAMED'; end if;
 if (select card_id from public.pending_transactions where id=(result->1->>'pending_transaction_id')::uuid) is not null then raise exception 'CSV_GUESSED'; end if;
 if (select card_id from public.pending_transactions where id=(result->2->>'pending_transaction_id')::uuid) is distinct from solo_card then raise exception 'CSV_SOLE'; end if;
 -- Replaying the same file returns the same drafts.
 if public.import_pending_purchase_rows(rows)->2->>'pending_transaction_id'<>result->2->>'pending_transaction_id' then raise exception 'CSV_REPLAY'; end if;

 failed := null;
 begin perform public.import_pending_purchase_rows(jsonb_build_array(rows->0||jsonb_build_object('card_id',solo_card)));
 exception when others then failed := sqlerrm; end;
 if failed is distinct from 'CSV_ROW_REJECTED' then raise exception 'CSV_OTHER_ACCOUNT %',failed; end if;
end $$;
rollback;
