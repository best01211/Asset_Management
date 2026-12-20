-- Collection status from phone signals and notification times: the three states, the 24-hour edge,
-- several phones and another user's signals.
begin;
create temporary table t_ids(owner uuid,other uuid);
insert into t_ids values ('56565656-0000-4000-8000-000000000001','56565656-0000-4000-8000-000000000002');
grant select on t_ids to authenticated;
-- Times are set directly here to sit right on the edge; the app only reaches the table through the RPC.
create temporary table t_status(label text primary key,result jsonb);
grant select,insert on t_status to authenticated;

-- 1. A user whose phone never sent a signal: collection counts as off.
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
do $$
declare r jsonb := public.notification_collection_status();
begin
 if r->>'status'<>'collector_off' or r->'last_heartbeat_at'<>'null'::jsonb or r->'last_notification_at'<>'null'::jsonb
  or r->'listener_enabled'<>'null'::jsonb then raise exception 'never seen wrong: %',r; end if;
 -- Bad input is refused.
 begin
  perform public.record_device_heartbeat('  ',true,'1.0');
  raise exception 'blank device accepted';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
 begin
  perform public.record_device_heartbeat('phone-a',null,'1.0');
  raise exception 'null listener accepted';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
 begin
  perform public.record_device_heartbeat('phone-a',true,repeat('9',51));
  raise exception 'long version accepted';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
 -- 2. A signal arrives, but no notification yet.
 r := public.record_device_heartbeat(' phone-a ',true,' 1.4.0 ');
 if r->>'device_id'<>'phone-a' or r->>'app_version'<>'1.4.0' or (r->>'last_seen_at')::timestamptz<>now() then
  raise exception 'heartbeat result wrong: %',r; end if;
 r := public.notification_collection_status();
 if r->>'status'<>'no_notifications' or (r->>'last_heartbeat_at')::timestamptz<>now()
  or (r->>'listener_enabled')::boolean is not true then raise exception 'signal only wrong: %',r; end if;
 -- The same phone again updates its one row.
 perform public.record_device_heartbeat('phone-a',true,'1.4.1');
 if (select count(*) from public.device_heartbeats)<>1 or (select app_version from public.device_heartbeats)<>'1.4.1' then
  raise exception 'heartbeat not updated in place'; end if;
end;
$$;
reset role;

-- 3. A card notification an hour ago: everything is fine.
insert into public.notification_events(user_id,device_event_id,source_package,received_at)
select owner,'status:1','com.shcard.smartpay',now()-interval '1 hour' from t_ids;
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
do $$
declare r jsonb := public.notification_collection_status();
begin
 if r->>'status'<>'ok' or (r->>'last_notification_at')::timestamptz<>now()-interval '1 hour' then
  raise exception 'ok wrong: %',r; end if;
 -- Notification access turned off on the phone: collection is off even though the app is alive.
 perform public.record_device_heartbeat('phone-a',false,'1.4.1');
 r := public.notification_collection_status();
 if r->>'status'<>'collector_off' or (r->>'listener_enabled')::boolean is not false then
  raise exception 'listener off wrong: %',r; end if;
 perform public.record_device_heartbeat('phone-a',true,'1.4.1');
 -- The user cannot write signals directly.
 begin
  insert into public.device_heartbeats values ((select owner from t_ids),'phone-x',now(),true,null);
  raise exception 'direct insert accepted';
 exception when insufficient_privilege then null; end;
end;
$$;
reset role;

-- 4. The 24-hour edge for the signal: exactly 24 hours is still on, one second more is off.
update public.device_heartbeats set last_seen_at=now()-interval '24 hours' where device_id='phone-a';
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
insert into t_status select 'beat 24h',public.notification_collection_status();
reset role;
update public.device_heartbeats set last_seen_at=now()-interval '24 hours 1 second' where device_id='phone-a';
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
insert into t_status select 'beat 24h+1s',public.notification_collection_status();
reset role;
-- 5. Two phones: the newer signal counts, so the stale phone does not raise a warning.
insert into public.device_heartbeats select owner,'phone-b',now()-interval '5 minutes',true,'1.4.1' from t_ids;
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
insert into t_status select 'two phones',public.notification_collection_status();
reset role;
-- 6. The 24-hour edge for notifications.
update public.notification_events set received_at=now()-interval '24 hours' where device_event_id='status:1';
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
insert into t_status select 'notice 24h',public.notification_collection_status();
reset role;
update public.notification_events set received_at=now()-interval '24 hours 1 second' where device_event_id='status:1';
set local role authenticated;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
insert into t_status select 'notice 24h+1s',public.notification_collection_status();
do $$
declare r jsonb;
begin
 select result into r from t_status where label='beat 24h';
 if r->>'status'<>'ok' then raise exception 'signal at 24h: %',r; end if;
 select result into r from t_status where label='beat 24h+1s';
 if r->>'status'<>'collector_off' or (r->>'last_heartbeat_at')::timestamptz<>now()-interval '24 hours 1 second' then
  raise exception 'signal past 24h: %',r; end if;
 select result into r from t_status where label='two phones';
 if r->>'status'<>'ok' or (r->>'last_heartbeat_at')::timestamptz<>now()-interval '5 minutes' then
  raise exception 'two phones: %',r; end if;
 select result into r from t_status where label='notice 24h';
 if r->>'status'<>'ok' then raise exception 'notification at 24h: %',r; end if;
 select result into r from t_status where label='notice 24h+1s';
 if r->>'status'<>'no_notifications'
  or (r->>'last_notification_at')::timestamptz<>now()-interval '24 hours 1 second' then
  raise exception 'notification past 24h: %',r; end if;
end;
$$;

-- 7. Another user sees none of these signals or notifications and has a status of their own.
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000002',true);
do $$
declare r jsonb := public.notification_collection_status();
begin
 if exists (select 1 from public.device_heartbeats) then raise exception 'other user sees signals'; end if;
 if r->>'status'<>'collector_off' or r->'last_heartbeat_at'<>'null'::jsonb or r->'last_notification_at'<>'null'::jsonb then
  raise exception 'other user status leaks: %',r; end if;
 -- Their phone with the same name is a separate row and leaves the first user's signal alone.
 perform public.record_device_heartbeat('phone-b',false,'0.9');
 if (select count(*) from public.device_heartbeats)<>1 then raise exception 'other user row count'; end if;
end;
$$;
select set_config('request.jwt.claim.sub','56565656-0000-4000-8000-000000000001',true);
do $$
declare r jsonb := public.notification_collection_status();
begin
 if r->>'status'<>'no_notifications' or (r->>'listener_enabled')::boolean is not true then
  raise exception 'first user changed by other: %',r; end if;
end;
$$;
reset role;
do $$
begin
 if has_function_privilege('anon','public.notification_collection_status()','execute')
  or has_function_privilege('anon','public.record_device_heartbeat(text,boolean,text)','execute') then
  raise exception 'anon may call collection RPCs'; end if;
end;
$$;
rollback;
