begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','55555555-0000-4000-8000-000000000001',true);
do $$
declare
 sh uuid:=public.create_krw_payment_account('신한 저축예금','asset');
 kb uuid:=public.create_krw_payment_account('KB 통장','asset');
 meals uuid:=public.create_krw_expense_category('배달');
 goods uuid:=public.create_krw_expense_category('생활');
 card uuid; draft uuid; purchase uuid; pay uuid; tr uuid; moved uuid; again uuid; key uuid:=gen_random_uuid();
 r jsonb; r2 jsonb; e1 uuid; n int; bal numeric;
begin
 card:=public.save_payment_card(jsonb_build_object('name','내일배움 신용카드 (신한)','kind','credit','settlement_account_id',sh));
 perform public.save_payment_card(jsonb_build_object('name','HeyYoung 체크 (신한)','kind','check','account_id',sh));
 perform public.record_account_opening_balance(sh,'500000','2026-12-01T00:00:00+09');
 perform public.record_account_opening_balance(kb,'100000','2026-12-01T00:00:00+09');

 -- 1. A card payment recorded at a guessed time moves to the real one; balances follow the new time.
 r:=public.ingest_bank_movement('r:e1','com.shinhan.sbanking','2026-12-14T18:03:20+09',sh,'out',69000,
  '2026-12-14T18:03:00+09','신한카드',431000);
 e1:=(r->>'bank_movement_id')::uuid; pay:=(r->>'card_payment_transaction_id')::uuid;
 -- Pretend the payment was first entered by hand at noon: move it there first, then back with the real time.
 r:=public.retime_transaction(pay,'2026-12-14T12:00:00+09','시각을 추정해 기록함',key);
 moved:=(r->>'transaction_id')::uuid;
 if moved=pay or (r->>'revision')::int<>1 or (r->>'replayed')::boolean then raise exception 'first move wrong: %',r; end if;
 -- The same request again returns the same move.
 r2:=public.retime_transaction(pay,'2026-12-14T12:00:00+09',' 시각을 추정해 기록함 ',key);
 if (r2->>'replayed')::boolean is not true or r2->>'transaction_id'<>r->>'transaction_id' then raise exception 'replay wrong: %',r2; end if;
 select count(*) into n from public.transactions where kind='card_payment';
 if n<>2 then raise exception 'replay posted again: % card payments',n; end if;
 -- The key with another time, or another move of the same original, is refused.
 begin
  perform public.retime_transaction(pay,'2026-12-14T13:00:00+09','시각을 추정해 기록함',key);
  raise exception 'key reuse accepted';
 exception when unique_violation then if sqlerrm<>'IDEMPOTENCY_KEY_REUSED' then raise; end if; end;
 begin
  perform public.retime_transaction(pay,'2026-12-14T13:00:00+09','다시',gen_random_uuid());
  raise exception 'moved twice';
 exception when unique_violation then if sqlerrm<>'TRANSACTION_ALREADY_REVERSED' then raise; end if; end;
 -- The bank notification follows the new payment instead of going back to review.
 if (select transaction_id from public.bank_movements where id=e1)<>moved then raise exception 'bank movement not moved'; end if;
 if exists (select 1 from public.list_bank_movements(100)) then raise exception 'movement back in review'; end if;
 -- At 12:30 the moved payment is in the balance; the original and its correction cancel out.
 select balance into bal from public.calculate_account_balance(sh,'2026-12-14T12:30:00+09');
 if bal<>431000 then raise exception 'balance after first move %',bal; end if;

 r:=public.retime_transaction(moved,'2026-12-14T18:03:00+09','실제 출금 시각 확인',gen_random_uuid());
 again:=(r->>'transaction_id')::uuid;
 if (r->>'revision')::int<>2 then raise exception 'second move revision %',r; end if;
 select balance into bal from public.calculate_account_balance(sh,'2026-12-14T12:30:00+09');
 if bal<>500000 then raise exception 'balance before payment %',bal; end if;
 select balance into bal from public.calculate_account_balance(sh,'2026-12-14T18:03:59+09');
 if bal<>431000 then raise exception 'balance after payment %',bal; end if;
 select balance into bal from public.calculate_account_balance(card,'2026-12-31T00:00:00+09');
 if bal<>-69000 and bal<>69000 then raise exception 'card balance %',bal; end if;
 select count(*) into n from public.list_transaction_retimings(again);
 if n<>2 or (select reason from public.list_transaction_retimings(again) where revision=1)<>'시각을 추정해 기록함'
  then raise exception 'history wrong'; end if;
 if (select difference_minor from public.list_bank_balance_checks() where account_id=sh)<>'0' then
  raise exception 'bank balance check still differs'; end if;

 -- 2. A split check-card purchase with memo, target and display name moves with all of them.
 draft:=public.create_pending_expense('배달의민족',18140,'2026-12-15T12:00:00+09','debit_card',sh,meals);
 perform public.save_pending_purchase_splits(draft,1,jsonb_build_array(
  jsonb_build_object('category_id',meals,'amount_minor','15000'),jsonb_build_object('category_id',goods,'amount_minor','3140')));
 purchase:=(public.approve_pending_expense(draft,2,gen_random_uuid())->>'transaction_id')::uuid;
 perform public.save_transaction_annotation(purchase,0,'야식',array['주말']);
 perform public.rename_transaction_merchant(purchase,'배민 야식');
 r:=public.retime_transaction(purchase,'2026-12-15T14:40:00+09','실제 결제 시각 확인',gen_random_uuid());
 moved:=(r->>'transaction_id')::uuid;
 if (select kind||'/'||amount_minor||'/'||merchant from public.transactions where id=moved)<>'purchase_debit/18140/배달의민족'
  then raise exception 'purchase not recorded again'; end if;
 if (select string_agg(c.name||'='||s.amount_minor,',' order by c.name) from public.transaction_splits s
  join public.categories c on c.id=s.category_id where s.transaction_id=moved)<>'배달=15000,생활=3140' then raise exception 'splits lost'; end if;
 if (select memo from public.transaction_annotations where transaction_id=moved) is distinct from '야식'
  or (select merchant from public.transaction_merchant_overrides where transaction_id=moved) is distinct from '배민 야식'
  or (select card_id from public.transaction_cards where transaction_id=moved) is distinct from
   (select card_id from public.transaction_cards where transaction_id=purchase) then raise exception 'details lost'; end if;
 if not exists (select 1 from public.purchase_reversals where original_purchase_id=purchase
  and transaction_id=(r->>'reversal_id')::uuid) then raise exception 'purchase not corrected'; end if;
 select balance into bal from public.calculate_account_balance(sh,'2026-12-15T13:00:00+09');
 if bal<>431000 then raise exception 'purchase still counted at noon: %',bal; end if;
 select balance into bal from public.calculate_account_balance(sh,'2026-12-15T15:00:00+09');
 if bal<>412860 then raise exception 'purchase not counted after move: %',bal; end if;

 -- 3. Corrected transactions are refused, and so are future times and unchanged times.
 tr:=(public.post_account_movement('own_transfer','20000','2026-12-16T10:00:00+09',gen_random_uuid(),sh,kb,null)->>'transaction_id')::uuid;
 perform public.reverse_own_transfer(tr,'중복 기록');
 begin
  perform public.retime_transaction(tr,'2026-12-16T11:00:00+09','시각',gen_random_uuid());
  raise exception 'reversed transfer moved';
 exception when unique_violation then if sqlerrm<>'TRANSACTION_ALREADY_REVERSED' then raise; end if; end;
 begin
  perform public.retime_transaction(purchase,'2026-12-15T15:00:00+09','시각',gen_random_uuid());
  raise exception 'moved purchase moved again';
 exception when unique_violation then if sqlerrm<>'TRANSACTION_ALREADY_REVERSED' then raise; end if; end;
 begin
  perform public.retime_transaction(moved,statement_timestamp()+interval '1 day','시각',gen_random_uuid());
  raise exception 'future time accepted';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
 begin
  perform public.retime_transaction(moved,'2026-12-15T14:40:00+09','시각',gen_random_uuid());
  raise exception 'same time accepted';
 exception when invalid_parameter_value then if sqlerrm<>'SAME_OCCURRED_AT' then raise; end if; end;

 -- 4. An own transfer moves too, between the same accounts.
 tr:=(public.post_account_movement('own_transfer','5000','2026-12-17T10:00:00+09',gen_random_uuid(),sh,kb,null)->>'transaction_id')::uuid;
 moved:=(public.retime_transaction(tr,'2026-12-17T09:00:00+09','시각',gen_random_uuid())->>'transaction_id')::uuid;
 if not exists (select 1 from public.account_movements where transaction_id=moved and debit_account_id=kb and credit_account_id=sh)
  then raise exception 'transfer accounts changed'; end if;
 select balance into bal from public.calculate_account_balance(kb,'2026-12-17T09:30:00+09');
 if bal<>105000 then raise exception 'kb balance %',bal; end if;
end;
$$;
-- Another user cannot move or read these.
select set_config('request.jwt.claim.sub','55555555-0000-4000-8000-000000000002',true);
do $$
begin
 if exists (select 1 from public.transaction_retimings) then raise exception 'other user sees moves'; end if;
 begin
  perform public.retime_transaction((select id from public.transactions limit 1),'2026-12-01T00:00:00+09','x',gen_random_uuid());
  raise exception 'other user moved';
 exception when others then if sqlerrm not in ('TRANSACTION_NOT_FOUND','INVALID_INPUT') then raise; end if; end;
end;
$$;
-- The balanced-ledger checks run at commit; run them now on everything above.
set constraints all immediate;
rollback;
