begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','54545454-0000-4000-8000-000000000001',true);
do $$
declare
 sh uuid:=public.create_krw_payment_account('신한 저축예금','asset');
 kb uuid:=public.create_krw_payment_account('KB 통장','asset');
 card uuid; samsung uuid; manual uuid; r jsonb; e1 uuid; e2 uuid; e3 uuid; e4 uuid; e5 uuid;
 tx1 uuid; tx2 uuid; rev uuid; n int; chk record;
begin
 card:=public.save_payment_card(jsonb_build_object('name','내일배움 신용카드 (신한)','kind','credit','settlement_account_id',sh));
 samsung:=public.save_payment_card(jsonb_build_object('name','iD 카드 (삼성)','kind','credit','settlement_account_id',kb));
 perform public.save_payment_card(jsonb_build_object('name','HeyYoung 체크 (신한)','kind','check','account_id',sh));
 perform public.record_account_opening_balance(sh,'500000','2026-12-01T00:00:00+09');

 -- 1. A card bill withdrawal is recorded as that card's payment, with nothing left for review.
 r:=public.ingest_bank_movement('c:e1','com.shinhan.sbanking','2026-12-14T18:03:20+09',sh,'out',69000,
  '2026-12-14T18:03:00+09','신한카드',431000);
 e1:=(r->>'bank_movement_id')::uuid; tx1:=(r->>'card_payment_transaction_id')::uuid;
 if tx1 is null or r->>'pair_id' is not null then raise exception 'card bill not recorded: %',r; end if;
 if (select status||'/'||resolution||'/'||transaction_id::text from public.bank_movements where id=e1)<>'confirmed/card_payment/'||tx1::text
  then raise exception 'movement state wrong'; end if;
 select t.kind,t.amount_minor,t.occurred_at,m.debit_account_id,m.credit_account_id into chk
 from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id where t.id=tx1;
 if chk.kind<>'card_payment' or chk.amount_minor<>69000 or chk.debit_account_id<>card or chk.credit_account_id<>sh
  or chk.occurred_at<>'2026-12-14T18:03:00+09' then raise exception 'card payment wrong: %',chk; end if;
 if exists (select 1 from public.list_bank_movements(100)) then raise exception 'card bill waits for review'; end if;

 -- A retry returns the same payment; the same event with another balance is a conflict.
 r:=public.ingest_bank_movement('c:e1','com.shinhan.sbanking','2026-12-14T18:03:20+09',sh,'out',69000,
  '2026-12-14T18:03:00+09','신한카드',431000);
 if (r->>'replayed')::boolean is not true or (r->>'card_payment_transaction_id')::uuid is distinct from tx1 then raise exception 'replay %',r; end if;
 begin
  perform public.ingest_bank_movement('c:e1','com.shinhan.sbanking','2026-12-14T18:03:20+09',sh,'out',69000,
   '2026-12-14T18:03:00+09','신한카드',1);
  raise exception 'balance change accepted';
 exception when unique_violation then null; end;
 if (select count(*) from public.transactions where kind='card_payment')<>1 then raise exception 'payment posted twice'; end if;

 -- 2. A payment already recorded by hand: the withdrawal joins it instead of posting another.
 manual:=(public.post_account_movement('card_payment','323050','2026-12-15T00:00:00+09',gen_random_uuid(),sh,card,null)->>'transaction_id')::uuid;
 r:=public.ingest_bank_movement('c:e2','com.shinhan.sbanking','2026-12-15T15:08:30+09',sh,'out',323050,
  '2026-12-15T15:08:00+09','신한 카드',107950);
 e2:=(r->>'bank_movement_id')::uuid;
 if (r->>'card_payment_transaction_id')::uuid is distinct from manual then raise exception 'did not join the manual payment: %',r; end if;
 if (select count(*) from public.transactions where kind='card_payment')<>2 then raise exception 'manual payment duplicated'; end if;
 -- The next bill of the same amount does not join a payment another withdrawal already recorded.
 r:=public.ingest_bank_movement('c:e2b','com.shinhan.sbanking','2026-12-15T15:09:30+09',sh,'out',323050,
  '2026-12-15T15:09:00+09','신한카드',null);
 if (r->>'card_payment_transaction_id')::uuid in (manual,tx1) or r->>'card_payment_transaction_id' is null then
  raise exception 'second bill reused a payment: %',r; end if;

 -- 3. Not a bill this account pays: another account, another issuer, or a check card stays for review.
 e3:=(public.ingest_bank_movement('c:e3','com.kbstar.kbbank','2026-12-16T09:00:10+09',kb,'out',10000,
  '2026-12-16T09:00:00+09','신한카드',null)->>'bank_movement_id')::uuid;
 e4:=(public.ingest_bank_movement('c:e4','com.shinhan.sbanking','2026-12-16T09:10:10+09',sh,'out',20000,
  '2026-12-16T09:10:00+09','KB국민카드',null)->>'bank_movement_id')::uuid;
 e5:=(public.ingest_bank_movement('c:e5','com.shinhan.sbanking','2026-12-16T09:20:10+09',sh,'out',30000,
  '2026-12-16T09:20:00+09','신한',null)->>'bank_movement_id')::uuid;
 if (select count(*) from public.bank_movements where id in (e3,e4,e5) and status='pending_review')<>3 then
  raise exception 'a non-bill withdrawal was recorded'; end if;
 -- Two credit cards of the same issuer paid from one account: which one is unknown, so it waits for review.
 perform public.save_payment_card(jsonb_build_object('name','Deep Dream (신한)','kind','credit','settlement_account_id',sh));
 r:=public.ingest_bank_movement('c:e6','com.shinhan.sbanking','2026-12-16T10:00:10+09',sh,'out',40000,
  '2026-12-16T10:00:00+09','신한카드',null);
 if r->>'card_payment_transaction_id' is not null then raise exception 'ambiguous card recorded'; end if;

 -- 4. The user says a waiting withdrawal paid a card; a deposit or an asset account is refused.
 r:=public.resolve_bank_movement(e3,1,'card_payment',null,samsung);
 if r->>'resolution'<>'card_payment' or (select debit_account_id from public.account_movements where transaction_id=(r->>'transaction_id')::uuid)<>samsung
  then raise exception 'manual card payment wrong %',r; end if;
 begin perform public.resolve_bank_movement(e4,1,'card_payment',null,kb); raise exception 'asset accepted as card';
 exception when invalid_parameter_value then null; end;

 -- 5. A wrong card payment is corrected: the original stays, the amount goes back, the withdrawal returns to review.
 rev:=(public.reverse_own_transfer(tx1,'카드 대금이 아니었음')->>'transaction_id')::uuid;
 if (select merchant from public.transactions where id=rev)<>'카드 대금 기록 정정' then raise exception 'reversal label'; end if;
 if (select status from public.bank_movements where id=e1)<>'pending_review' then raise exception 'movement not returned'; end if;
 if not exists (select 1 from public.transactions where id=tx1 and kind='card_payment') then raise exception 'original removed'; end if;
 -- Recorded again, it posts a new payment instead of returning the corrected one.
 tx2:=(public.resolve_bank_movement(e1,(select version from public.bank_movements where id=e1),'card_payment',null,card)->>'transaction_id')::uuid;
 if tx2=tx1 then raise exception 'corrected payment reused'; end if;

 -- 6. The bank's balance next to the ledger at that moment: 500,000 - 69,000 (corrected, then again) - 323,050 - 323,050.
 select * into chk from public.list_bank_balance_checks() where account_id=sh;
 if chk.reported_minor<>'107950' or chk.observed_at<>'2026-12-15T15:08:00+09' then raise exception 'latest check wrong %',chk; end if;
 if chk.ledger_minor<>'107950' or chk.difference_minor<>'0' or chk.waiting_count<>0 then raise exception 'ledger comparison wrong %',chk; end if;
 if exists (select 1 from public.list_bank_balance_checks() where account_id=kb) then raise exception 'no balance reported for kb'; end if;

 -- Another user sees nothing and corrects nothing.
 perform set_config('request.jwt.claim.sub','54545454-0000-4000-8000-000000000002',true);
 if exists (select 1 from public.list_bank_balance_checks()) then raise exception 'another user reads balance checks'; end if;
 begin perform public.reverse_own_transfer(tx2,'남의 카드 대금'); raise exception 'another user corrected a payment';
 exception when no_data_found then null; end;
 perform set_config('request.jwt.claim.sub','54545454-0000-4000-8000-000000000001',true);
end;
$$;
-- The balanced-ledger checks run at commit; run them now on everything above.
set constraints all immediate;
rollback;
