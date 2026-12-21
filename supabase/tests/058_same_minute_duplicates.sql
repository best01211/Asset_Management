begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','58585858-0000-4000-8000-000000000001',true);
do $$
declare
 kb uuid:=public.create_krw_payment_account('KB 통장','asset');
 sh uuid:=public.create_krw_payment_account('신한 통장','asset');
 cat uuid:=public.create_krw_expense_category('구독');
 card uuid; other_card uuid; typed uuid; r jsonb; d uuid; again uuid; base jsonb;
begin
 card:=public.save_payment_card(jsonb_build_object('name','나라사랑 체크 (KB)','kind','check','account_id',kb));
 other_card:=public.save_payment_card(jsonb_build_object('name','다른 체크 (KB)','kind','check','account_id',kb));

 -- The user typed the payment in by hand and recorded it.
 r:=public.create_manual_pending_expense('카카오 멤버쉽',4900,'2026-12-14T09:21:00+09','debit_card',kb,cat,gen_random_uuid(),card);
 typed:=(r->>'pending_transaction_id')::uuid;
 perform public.approve_pending_expense(typed,1,gen_random_uuid());
 if (select status from public.pending_transactions where id=typed)<>'confirmed' then raise exception 'not confirmed'; end if;

 -- 1. The phone sends the same payment days later, with the app's own merchant wording and seconds in the time.
 base:=jsonb_build_object('status','parsed','merchant','카카오MY구','amount_minor',4900,'occurred_at','2026-12-14T09:21:00+09:00',
  'payment_method','debit_card','payment_account_id',kb,'category_id',cat,'card_id',card);
 r:=public.ingest_notification_event('dup:a','com.kbstar.kbbank','2026-12-14T09:21:11+09',base);
 d:=(r->>'pending_transaction_id')::uuid;
 if r->>'status'<>'candidate_ready' then raise exception 'result %',r; end if;
 if not exists (select 1 from public.pending_transactions where id=d and status='duplicate_suspected'
  and duplicate_of_pending_id=typed and version=1) then raise exception 'not flagged as duplicate'; end if;
 if (select count(*) from public.audit_logs where entity_id=d and action='duplicate_flag'
  and details->>'reference_id'=typed::text and (details->>'automatic')::boolean)<>1 then raise exception 'flag not audited'; end if;
 -- Sending it again changes nothing.
 r:=public.ingest_notification_event('dup:a','com.kbstar.kbbank','2026-12-14T09:21:11+09',base);
 if (r->>'pending_transaction_id')::uuid<>d or (select count(*) from public.audit_logs where entity_id=d)<>1
 then raise exception 'replay flagged again'; end if;
 -- The user can still keep it, or leave it out, as with a duplicate flagged by hand.
 if public.review_pending_duplicate(d,1,'keep')->>'status'<>'pending_review' then raise exception 'keep failed'; end if;

 -- 2. A waiting draft counts too, and seconds within the same minute do not matter.
 r:=public.ingest_notification_event('dup:b','com.kbstar.kbbank','2026-12-20T20:21:39+09',
  base||jsonb_build_object('merchant','모두의주차장','amount_minor',15000,'occurred_at','2026-12-20T20:21:00+09:00'));
 again:=(r->>'pending_transaction_id')::uuid;
 if (select status from public.pending_transactions where id=again)<>'pending_review' then raise exception 'first one flagged'; end if;
 r:=public.ingest_notification_event('dup:c','com.kbstar.kbbank','2026-12-20T20:21:59+09',
  base||jsonb_build_object('merchant','모두의주차장(구)','amount_minor',15000,'occurred_at','2026-12-20T20:21:38+09:00'));
 if (select duplicate_of_pending_id from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)
  is distinct from again then raise exception 'waiting draft not matched'; end if;

 -- 3. Not the same payment: another minute, amount, account or card, or a draft the user left out.
 r:=public.ingest_notification_event('dup:d','com.kbstar.kbbank','2026-12-20T20:22:01+09',
  base||jsonb_build_object('amount_minor',15000,'occurred_at','2026-12-20T20:22:00+09:00'));
 if (select status from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)<>'pending_review'
 then raise exception 'next minute flagged'; end if;
 r:=public.ingest_notification_event('dup:e','com.kbstar.kbbank','2026-12-14T09:21:30+09',base||jsonb_build_object('amount_minor',4901));
 if (select status from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)<>'pending_review'
 then raise exception 'other amount flagged'; end if;
 r:=public.ingest_notification_event('dup:f','com.shinhan.sbanking','2026-12-14T09:21:30+09',
  base||jsonb_build_object('payment_account_id',sh,'card_id',null));
 if (select status from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)<>'pending_review'
 then raise exception 'other account flagged'; end if;
 r:=public.ingest_notification_event('dup:g','com.kbstar.kbbank','2026-12-14T09:21:40+09',base||jsonb_build_object('card_id',other_card));
 if (select status from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)<>'pending_review'
 then raise exception 'other card flagged'; end if;
 perform public.dismiss_pending_transaction(again,1);
 r:=public.ingest_notification_event('dup:h','com.kbstar.kbbank','2026-12-20T20:21:50+09',
  base||jsonb_build_object('amount_minor',15000,'occurred_at','2026-12-20T20:21:00+09:00','card_id',null));
 if (select duplicate_of_pending_id from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)
  is not distinct from again then raise exception 'dismissed draft matched'; end if;

 -- Another user's payment is never a match.
 perform set_config('request.jwt.claim.sub','58585858-0000-4000-8000-000000000002',true);
 kb:=public.create_krw_payment_account('KB 통장','asset');
 cat:=public.create_krw_expense_category('구독');
 r:=public.ingest_notification_event('dup:a','com.kbstar.kbbank','2026-12-14T09:21:11+09',
  base||jsonb_build_object('payment_account_id',kb,'category_id',cat,'card_id',null));
 if (select status from public.pending_transactions where id=(r->>'pending_transaction_id')::uuid)<>'pending_review'
 then raise exception 'other user matched'; end if;
end;
$$;
rollback;
