begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','59595959-0000-4000-8000-000000000001',true);
-- What a request's commit does: the checks and corrections left to the end of the transaction run now.
create function pg_temp.commit_request() returns void language plpgsql as $$
begin set constraints all immediate; set constraints all deferred; end;
$$;
-- The card app's notification, always on the credit card the app is linked to.
create function pg_temp.card_app(p_event text,p_merchant text,p_amount bigint,p_at timestamptz) returns uuid language sql as $$
 select (public.ingest_notification_event(p_event,'com.shcard.smartpay',p_at+interval '44 seconds',jsonb_build_object(
  'status','parsed','merchant',p_merchant,'amount_minor',p_amount,'occurred_at',to_char(p_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'payment_method','credit_card','payment_account_id',c.id,'category_id',k.id,'card_id',c.id))->>'pending_transaction_id')::uuid
 from public.payment_cards c,public.categories k where c.name='내일배움 신용카드 (신한)' and k.name='묶기 시험';
$$;
create function pg_temp.bank_app(p_event text,p_party text,p_amount bigint,p_at timestamptz,p_balance bigint default null) returns uuid language sql as $$
 select (public.ingest_bank_movement(p_event,'com.shinhan.sbanking',p_at+interval '46 seconds',a.id,'out',p_amount,p_at,p_party,p_balance)
  ->>'bank_movement_id')::uuid from public.financial_accounts a where a.name='신한 저축예금';
$$;
create function pg_temp.draft(p uuid) returns text language sql as $$
 select d.status||'/'||d.payment_method||'/'||coalesce(c.name,'-')||'/'||a.name from public.pending_transactions d
 join public.financial_accounts a on a.id=d.payment_account_id left join public.payment_cards c on c.id=d.card_id where d.id=p;
$$;
create function pg_temp.joined(p_movement uuid,p_draft uuid) returns boolean language sql as $$
 select purchase_pending_id is not distinct from p_draft from public.bank_movements where id=p_movement;
$$;
create function pg_temp.expect(p_ok boolean,p_what text) returns void language plpgsql as $$
begin if p_ok is not true then raise exception 'FAILED: %',p_what; end if; end;
$$;
create function pg_temp.approve(p uuid) returns uuid language sql as $$
 select (public.approve_pending_expense(p,(select version from public.pending_transactions where id=p),gen_random_uuid())->>'transaction_id')::uuid;
$$;

do $$
declare
 sh uuid:=public.create_krw_payment_account('신한 저축예금','asset');
 kb uuid:=public.create_krw_payment_account('KB 통장','asset');
 cat uuid:=public.create_krw_expense_category('묶기 시험');
 credit uuid; chk uuid; samsung uuid; kbcheck uuid;
 check_draft text:='pending_review/debit_card/HeyYoung 체크 (신한)/신한 저축예금';
 credit_draft text:='pending_review/credit_card/내일배움 신용카드 (신한)/내일배움 신용카드 (신한)';
 d uuid; d2 uuid; m uuid; m2 uuid; t uuid; tx uuid; tx2 uuid; r jsonb; b record; n int;
begin
 credit:=public.save_payment_card(jsonb_build_object('name','내일배움 신용카드 (신한)','kind','credit','settlement_account_id',sh));
 samsung:=public.save_payment_card(jsonb_build_object('name','iD 카드 (삼성)','kind','credit','settlement_account_id',sh));
 chk:=public.save_payment_card(jsonb_build_object('name','HeyYoung 체크 (신한)','kind','check','account_id',sh));
 kbcheck:=public.save_payment_card(jsonb_build_object('name','나라사랑 체크 (국민)','kind','check','account_id',kb));
 perform public.record_account_opening_balance(sh,'496764','2026-12-01T00:00:00+09');

 -- 1. The card app first, then the bank app.
 d:=pg_temp.card_app('m:c1','엘지생활건강',19100,'2026-12-20T13:34:00+09');
 perform pg_temp.expect(pg_temp.draft(d)=credit_draft,'the card app alone means the linked card');
 m:=pg_temp.bank_app('m:b1','엘지생활건강',19100,'2026-12-20T13:34:00+09',477664);
 perform pg_temp.expect(pg_temp.draft(d)=check_draft and pg_temp.joined(m,d),'card app first');
 perform pg_temp.expect(not exists (select 1 from public.list_bank_movements(100)),'the withdrawal is not listed on its own');
 perform pg_temp.expect((select count(*) from public.audit_logs where entity_id=d and action='check_card_match'
  and details->>'bank_movement_id'=m::text and details#>>'{before,card_id}'=credit::text and details#>>'{after,card_id}'=chk::text)=1,'audited');
 -- Both notifications sent again are recognized, and change nothing.
 perform pg_temp.expect(pg_temp.card_app('m:c1','엘지생활건강',19100,'2026-12-20T13:34:00+09')=d,'card replay');
 perform pg_temp.expect(pg_temp.bank_app('m:b1','엘지생활건강',19100,'2026-12-20T13:34:00+09',477664)=m,'bank replay');
 begin
  perform pg_temp.card_app('m:c1','엘지생활건강',19101,'2026-12-20T13:34:00+09');
  raise exception 'changed replay accepted';
 exception when unique_violation then null; end;
 perform pg_temp.expect((select version from public.pending_transactions where id=d)=2 and pg_temp.draft(d)=check_draft,'replay changes nothing');
 -- It is decided with the purchase, never on its own.
 begin
  perform public.resolve_bank_movement(m,(select version from public.bank_movements where id=m),'expense',cat);
  raise exception 'joined withdrawal decided on its own';
 exception when raise_exception then if sqlerrm<>'STALE_OR_NOT_REVIEWABLE' then raise; end if; end;
 -- Until it is confirmed the ledger lacks it, so the balance difference cannot be settled yet.
 select * into b from public.list_bank_balance_checks() where account_id=sh;
 perform pg_temp.expect(b.waiting_count=1 and b.difference_minor='-19100','unconfirmed purchase still counts as waiting');
 begin
  perform public.record_bank_balance_adjustment(m,'-19100',gen_random_uuid());
  raise exception 'settled before the purchase was confirmed';
 exception when raise_exception then if sqlerrm<>'BANK_MOVEMENTS_WAITING' then raise; end if; end;
 tx:=pg_temp.approve(d);
 perform pg_temp.expect((select status||'/'||resolution||'/'||transaction_id from public.bank_movements where id=m)='confirmed/expense/'||tx,'confirmed together');
 perform pg_temp.expect((select account_id from public.ledger_entries where transaction_id=tx and side='credit')=sh,'paid from the bank account');
 perform pg_temp.expect((select card_id from public.transaction_cards where transaction_id=tx)=chk,'paid with the check card');
 select * into b from public.list_bank_balance_checks() where account_id=sh;
 perform pg_temp.expect(b.waiting_count=0 and b.difference_minor='0','balance matches after confirming once');

 -- 2. The bank app first, then the card app, a minute boundary between them.
 m:=pg_temp.bank_app('m:b2','쿠팡이츠',18170,'2026-12-25T21:43:00+09',459494);
 perform pg_temp.expect(exists (select 1 from public.list_bank_movements(100) where id=m),'the bank app alone waits for review');
 d:=pg_temp.card_app('m:c2','쿠팡이츠',18170,'2026-12-25T21:44:00+09');
 perform pg_temp.expect(pg_temp.draft(d)=check_draft and pg_temp.joined(m,d),'bank app first');
 perform pg_temp.expect((select occurred_at from public.pending_transactions where id=d)='2026-12-25T21:43:00+09','takes the bank''s minute');
 perform pg_temp.expect(pg_temp.card_app('m:c2','쿠팡이츠',18170,'2026-12-25T21:44:00+09')=d,'card replay after joining');
 perform pg_temp.approve(d);
 select * into b from public.list_bank_balance_checks() where account_id=sh;
 perform pg_temp.expect(b.reported_minor='459494' and b.difference_minor='0' and b.waiting_count=0,'balance matches in the other order');

 -- 3. Left out, or changed to another amount or account: the withdrawal waits on its own again. Other edits keep it.
 d:=pg_temp.card_app('m:c3','서점',7000,'2026-12-10T10:00:00+09'); m:=pg_temp.bank_app('m:b3','서점',7000,'2026-12-10T10:00:00+09');
 perform public.edit_pending_expense(d,2,'동네 서점','7000','2026-12-10T10:00:30+09','debit_card',sh,cat,chk);
 perform pg_temp.expect(pg_temp.joined(m,d),'renaming keeps the withdrawal');
 perform public.dismiss_pending_transaction(d,3);
 perform pg_temp.expect(pg_temp.joined(m,null) and exists (select 1 from public.list_bank_movements(100) where id=m),'left out');
 d:=pg_temp.card_app('m:c4','약국',8000,'2026-12-10T11:00:00+09'); m:=pg_temp.bank_app('m:b4','약국',8000,'2026-12-10T11:00:00+09');
 perform public.edit_pending_expense(d,2,'약국','8100','2026-12-10T11:00:00+09','debit_card',sh,cat,chk);
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.draft(d)=check_draft,'another amount');
 -- 4. A payer the user chose is kept: put back on the credit card it stays there, also when a withdrawal comes later.
 d:=pg_temp.card_app('m:c5','빵집',9000,'2026-12-10T12:00:00+09'); m:=pg_temp.bank_app('m:b5','빵집',9000,'2026-12-10T12:00:00+09');
 perform public.edit_pending_expense(d,2,'빵집','9000','2026-12-10T12:00:00+09','credit_card',credit,cat,credit);
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.draft(d)=credit_draft,'another account');
 perform public.resolve_bank_movement(m,(select version from public.bank_movements where id=m),'dismiss');
 m:=pg_temp.bank_app('m:b5b','빵집',9000,'2026-12-10T12:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.draft(d)=credit_draft,'the user''s card is kept');

 -- 5. More than one possible purchase, or more than one possible withdrawal: nothing is joined.
 d:=pg_temp.card_app('m:c6','카페',4500,'2026-12-11T10:00:00+09'); d2:=pg_temp.card_app('m:c7','카페',4500,'2026-12-11T10:01:00+09');
 m:=pg_temp.bank_app('m:b6','카페',4500,'2026-12-11T10:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.draft(d)=credit_draft and pg_temp.draft(d2)=credit_draft,'two purchases');
 m:=pg_temp.bank_app('m:b8','카페',4600,'2026-12-11T11:00:00+09'); m2:=pg_temp.bank_app('m:b9','카페',4600,'2026-12-11T11:00:00+09');
 d:=pg_temp.card_app('m:c8','카페',4600,'2026-12-11T11:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.joined(m2,null) and pg_temp.draft(d)=credit_draft,'two withdrawals');
 -- Two payments of the same amount that each came with their withdrawal are both joined.
 d:=pg_temp.card_app('m:c10','버스',1500,'2026-12-11T12:00:00+09'); m:=pg_temp.bank_app('m:b10','버스',1500,'2026-12-11T12:00:00+09');
 d2:=pg_temp.card_app('m:c11','버스',1500,'2026-12-11T12:01:00+09'); m2:=pg_temp.bank_app('m:b11','버스',1500,'2026-12-11T12:01:00+09');
 perform pg_temp.expect(pg_temp.joined(m,d) and pg_temp.joined(m2,d2),'two payments in turn');

 -- 6. Not this payment: two minutes apart, another amount, another issuer's card, or another bank's account.
 d:=pg_temp.card_app('m:c12','마트',5000,'2026-12-12T10:00:00+09');
 m:=pg_temp.bank_app('m:b12','마트',5000,'2026-12-12T10:02:00+09'); m2:=pg_temp.bank_app('m:b13','마트',5001,'2026-12-12T10:00:00+09');
 perform public.ingest_bank_movement('m:b14','com.kbstar.kbbank','2026-12-12T10:00:46+09',kb,'out',5000,'2026-12-12T10:00:00+09','마트');
 perform pg_temp.expect(pg_temp.draft(d)=credit_draft and not exists (select 1 from public.bank_movements where purchase_pending_id=d),'not the same payment');
 r:=public.ingest_notification_event('m:s1','kr.co.samsungcard.mpocket','2026-12-12T12:00:10+09',jsonb_build_object('status','parsed','merchant','극장',
  'amount_minor',15000,'occurred_at','2026-12-12T12:00:00+09:00','payment_method','credit_card','payment_account_id',samsung,'category_id',cat,'card_id',samsung));
 m:=pg_temp.bank_app('m:b15','극장',15000,'2026-12-12T12:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and (select card_id from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)=samsung,'another issuer');

 -- 7. A check card the notification already named stays; the withdrawal just joins it.
 r:=public.ingest_notification_event('m:k1','com.kbstar.kbbank','2026-12-12T13:00:10+09',jsonb_build_object('status','parsed','merchant','주차장',
  'amount_minor',3000,'occurred_at','2026-12-12T13:00:00+09:00','payment_method','debit_card','payment_account_id',kb,'category_id',cat,'card_id',kbcheck));
 d:=(r->>'pending_transaction_id')::uuid;
 r:=public.ingest_bank_movement('m:k2','com.kbstar.kbbank','2026-12-12T13:00:11+09',kb,'out',3000,'2026-12-12T13:00:00+09','주차장');
 perform pg_temp.expect((r->>'purchase_pending_id')::uuid=d and (select version||'/'||card_id from public.pending_transactions where id=d)='1/'||kbcheck,'named card kept');

 -- 8. A card bill is a card payment and a transfer stays a transfer, also with a purchase of the same amount beside it.
 d:=pg_temp.card_app('m:c16','가전',50000,'2026-12-13T10:00:00+09');
 r:=public.ingest_bank_movement('m:b16','com.shinhan.sbanking','2026-12-13T10:00:46+09',sh,'out',50000,'2026-12-13T10:00:00+09','신한카드');
 perform pg_temp.expect(r->>'card_payment_transaction_id' is not null and pg_temp.draft(d)=credit_draft,'card bill');
 d:=pg_temp.card_app('m:c17','가전',60000,'2026-12-13T11:00:00+09');
 perform public.ingest_bank_movement('m:b17','com.kbstar.kbbank','2026-12-13T11:00:20+09',kb,'in',60000,'2026-12-13T11:00:00+09','이체');
 m:=pg_temp.bank_app('m:b18','이체',60000,'2026-12-13T11:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and (select pair_id from public.bank_movements where id=m) is not null and pg_temp.draft(d)=credit_draft,'own transfer');

 -- 9. Already confirmed on the credit card: nothing is changed, the withdrawal names the purchase.
 d:=pg_temp.card_app('m:c20','화장품',21000,'2026-12-14T10:00:00+09'); tx:=pg_temp.approve(d);
 m:=pg_temp.bank_app('m:b20','화장품',21000,'2026-12-14T10:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.draft(d)=replace(credit_draft,'pending_review','confirmed'),'confirmed purchase kept');
 select * into b from public.list_bank_movements(100) where id=m;
 perform pg_temp.expect(b.credit_purchase_id=d and b.credit_purchase_status='confirmed' and b.credit_purchase_transaction_id=tx
  and b.card_purchase_id is null,'the withdrawal names the credit card purchase');
 -- Corrected and entered again on the check card, the withdrawal joins the new one.
 perform public.reverse_confirmed_purchase(tx,'체크카드로 결제함'); perform pg_temp.commit_request();
 perform pg_temp.expect((select credit_purchase_id from public.list_bank_movements(100) where id=m) is null,'a corrected purchase is not named');
 t:=(public.create_manual_pending_expense('화장품',21000,'2026-12-14T10:00:00+09','debit_card',sh,cat,gen_random_uuid(),chk)->>'pending_transaction_id')::uuid;
 tx2:=pg_temp.approve(t);
 perform pg_temp.expect((select status||'/'||transaction_id from public.bank_movements where id=m)='confirmed/'||tx2,'joined the purchase entered again');
 -- The same, entered again before the first one was corrected.
 d:=pg_temp.card_app('m:c21','화장품',22000,'2026-12-14T11:00:00+09'); tx:=pg_temp.approve(d);
 m:=pg_temp.bank_app('m:b21','화장품',22000,'2026-12-14T11:00:00+09');
 t:=(public.create_manual_pending_expense('화장품',22000,'2026-12-14T11:00:00+09','debit_card',sh,cat,gen_random_uuid(),chk)->>'pending_transaction_id')::uuid;
 tx2:=pg_temp.approve(t);
 perform pg_temp.expect(pg_temp.joined(m,null),'two purchases until one is corrected');
 perform public.reverse_confirmed_purchase(tx,'체크카드로 결제함'); perform pg_temp.commit_request();
 perform pg_temp.expect((select status||'/'||transaction_id from public.bank_movements where id=m)='confirmed/'||tx2,'joined after the correction');

 -- 10. A joined purchase moved to another time takes its withdrawal along; corrected, it gives the withdrawal back.
 tx:=(public.retime_transaction(tx2,'2026-12-14T09:00:00+09','시각 정정',gen_random_uuid())->>'transaction_id')::uuid;
 perform pg_temp.commit_request();
 perform pg_temp.expect((select status||'/'||transaction_id from public.bank_movements where id=m)='confirmed/'||tx,'follows the moved purchase');
 perform public.reverse_confirmed_purchase(tx,'잘못 넣음'); perform pg_temp.commit_request();
 perform pg_temp.expect((select status from public.bank_movements where id=m)='pending_review' and pg_temp.joined(m,null),'back to review');

 -- 11. A purchase that moved to the check card is compared for duplicates as a check card purchase.
 t:=(public.create_manual_pending_expense('문구점',2500,'2026-12-15T10:00:10+09','debit_card',sh,cat,gen_random_uuid(),chk)->>'pending_transaction_id')::uuid;
 perform pg_temp.approve(t);
 m:=pg_temp.bank_app('m:b22','문구점',2500,'2026-12-15T10:00:00+09'); m2:=pg_temp.bank_app('m:b23','문구점',2500,'2026-12-15T10:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,t) and pg_temp.joined(m2,null),'the hand-typed purchase takes one withdrawal');
 d:=pg_temp.card_app('m:c22','문구점',2500,'2026-12-15T10:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m2,d) and pg_temp.draft(d)=replace(check_draft,'pending_review','duplicate_suspected')
  and (select duplicate_of_pending_id from public.pending_transactions where id=d)=t,'flagged as a possible duplicate');
 perform pg_temp.expect((select (details->>'version')::int from public.audit_logs where entity_id=d and action='duplicate_flag')=2,'flag version');
 perform public.review_pending_duplicate(d,2,'dismiss');
 perform pg_temp.expect(pg_temp.joined(m2,null),'a dismissed duplicate gives its withdrawal back');

 -- 12. Two check cards on the account: which one paid is unknown, so nothing changes.
 perform public.save_payment_card(jsonb_build_object('name','다른 체크 (신한)','kind','check','account_id',sh));
 d:=pg_temp.card_app('m:c24','식당',11000,'2026-12-16T10:00:00+09'); m:=pg_temp.bank_app('m:b24','식당',11000,'2026-12-16T10:00:00+09');
 perform pg_temp.expect(pg_temp.joined(m,null) and pg_temp.draft(d)=credit_draft,'two check cards');

 -- 13. Another user sees nothing of it.
 perform set_config('request.jwt.claim.sub','59595959-0000-4000-8000-000000000002',true);
 perform pg_temp.expect(not exists (select 1 from public.list_bank_movements(100)),'other user');
 perform set_config('request.jwt.claim.sub','59595959-0000-4000-8000-000000000001',true);
end;
$$;
set constraints all immediate;
rollback;
