begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','52525252-0000-4000-8000-000000000001',true);
do $$
declare
 acc uuid:=public.create_krw_payment_account('제외 통장','asset');
 cat uuid:=public.create_krw_expense_category('제외 분류');
 ok jsonb; r jsonb; a uuid; b uuid; ev uuid; ready uuid;
begin
 ok:=jsonb_build_object('status','parsed','merchant','카드 확인','amount_minor',100,'occurred_at','2026-12-15T09:02:00+09:00',
  'payment_method','debit_card','payment_account_id',acc,'category_id',cat);
 r:=public.ingest_notification_event('dismiss:a','com.shcard.smartpay','2026-12-15T09:02:18+09',ok);
 a:=(r->>'pending_transaction_id')::uuid; ready:=(r->>'event_id')::uuid;
 r:=public.ingest_notification_event('dismiss:b','com.shcard.smartpay','2026-12-15T09:03:18+09',ok);
 b:=(r->>'pending_transaction_id')::uuid;
 perform public.review_pending_duplicate(b,1,'flag',a);

 begin perform public.dismiss_pending_transaction(a,9); raise exception 'stale version accepted';
 exception when raise_exception then if sqlerrm<>'STALE_OR_NOT_REVIEWABLE' then raise; end if; end;
 begin perform public.dismiss_pending_transaction(b,1); raise exception 'duplicate_suspected accepted';
 exception when raise_exception then if sqlerrm<>'STALE_OR_NOT_REVIEWABLE' then raise; end if; end;
 begin perform public.dismiss_pending_transaction(null,1); raise exception 'null accepted';
 exception when invalid_parameter_value then null; end;

 r:=public.dismiss_pending_transaction(a,1);
 if r<>'{"status":"dismissed","version":2}'::jsonb then raise exception 'dismiss result %',r; end if;
 if (select status from public.pending_transactions where id=a)<>'dismissed' then raise exception 'not dismissed'; end if;
 if not exists (select 1 from public.pending_transactions where id=b and status='pending_review'
  and duplicate_of_pending_id is null and version=2) then raise exception 'duplicate not released'; end if;
 if exists (select 1 from public.transactions) then raise exception 'ledger posted'; end if;
 begin perform public.approve_pending_expense(a,2,gen_random_uuid()); raise exception 'dismissed approved';
 exception when raise_exception then if sqlerrm='dismissed approved' then raise; end if; end;
 -- The phone sending the same notification again does not bring the payment back.
 r:=public.ingest_notification_event('dismiss:a','com.shcard.smartpay','2026-12-15T09:02:18+09',ok);
 if (r->>'pending_transaction_id')::uuid<>a or (select status from public.pending_transactions where id=a)<>'dismissed'
 then raise exception 'replay revived it'; end if;

 r:=public.ingest_notification_event('dismiss:c','com.shinhan.sbanking','2026-12-15T15:09:01+09','{"status":"failed","error_code":"missing_fields"}');
 ev:=(r->>'event_id')::uuid;
 if not exists (select 1 from public.list_notification_recovery() where event_id=ev) then raise exception 'not listed'; end if;
 begin perform public.dismiss_notification_event(ready); raise exception 'event with payment accepted';
 exception when unique_violation then null; end;

 perform set_config('request.jwt.claim.sub','52525252-0000-4000-8000-000000000002',true);
 begin perform public.dismiss_notification_event(ev); raise exception 'other user event accepted';
 exception when no_data_found then null; end;
 begin perform public.dismiss_pending_transaction(b,2); raise exception 'other user payment accepted';
 exception when no_data_found then null; end;
 perform set_config('request.jwt.claim.sub','52525252-0000-4000-8000-000000000001',true);

 perform public.dismiss_notification_event(ev);
 perform public.dismiss_notification_event(ev);
 if exists (select 1 from public.list_notification_recovery() where event_id=ev) then raise exception 'still listed'; end if;
 if (select count(*) from public.audit_logs where entity_id=ev)<>1 then raise exception 'audit count wrong'; end if;
end;
$$;
reset role;
set local role anon;
do $$ begin
 perform public.dismiss_pending_transaction(gen_random_uuid(),1); raise exception 'anon allowed';
exception when insufficient_privilege then null; end; $$;
rollback;
