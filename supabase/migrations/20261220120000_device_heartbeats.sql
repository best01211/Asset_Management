-- The phone app reports now and then that it is alive and whether it may read notifications. When the phone puts
-- the app to sleep, collection stops without a sound and payments go missing; these signals, together with the time
-- of the last card or bank notification, let the web and the app warn the user.
--   collector_off     no signal from any phone for more than 24 hours (or none ever), or the latest signal says
--                     notification access is off
--   no_notifications  signals arrive, but no card or bank notification came in for more than 24 hours
--   ok                otherwise
-- Exactly 24 hours is still ok; only longer than that counts as missing.

create table public.device_heartbeats (
 user_id uuid not null,
 device_id text not null check (length(trim(device_id)) between 1 and 200),
 last_seen_at timestamptz not null,
 listener_enabled boolean not null,
 app_version text check (app_version is null or length(app_version) between 1 and 40),
 primary key (user_id,device_id)
);
alter table public.device_heartbeats enable row level security;
revoke all on public.device_heartbeats from public,anon,authenticated;
grant select on public.device_heartbeats to authenticated;
create policy device_heartbeats_owner on public.device_heartbeats for select to authenticated
 using (user_id=(select auth.uid()));
-- The status reads the newest signal of the user.
create index device_heartbeats_latest_idx on public.device_heartbeats(user_id,last_seen_at desc);

create function public.record_device_heartbeat(
 p_device_id text,p_listener_enabled boolean,p_app_version text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 device text := trim(p_device_id);
 version text := nullif(trim(p_app_version),'');
 saved public.device_heartbeats%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if coalesce(length(device),0) not between 1 and 200 or p_listener_enabled is null
  or coalesce(length(version),0)>40 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 insert into public.device_heartbeats(user_id,device_id,last_seen_at,listener_enabled,app_version)
 values (uid,device,now(),p_listener_enabled,version)
 on conflict (user_id,device_id) do update
  set last_seen_at=excluded.last_seen_at,listener_enabled=excluded.listener_enabled,app_version=excluded.app_version
 returning * into saved;
 return jsonb_build_object('device_id',saved.device_id,'last_seen_at',saved.last_seen_at,
  'listener_enabled',saved.listener_enabled,'app_version',saved.app_version);
end;
$$;

create function public.notification_collection_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 beat public.device_heartbeats%rowtype;
 last_notification timestamptz;
 cutoff timestamptz := now()-interval '24 hours';
 status text;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 select * into beat from public.device_heartbeats
 where user_id=uid order by last_seen_at desc,device_id limit 1;
 -- Every card and bank notification the server took in, whether it became a draft, a bank movement or was dismissed.
 select max(received_at) into last_notification from public.notification_events where user_id=uid;
 status := case
  when beat.last_seen_at is null or beat.last_seen_at<cutoff or not beat.listener_enabled then 'collector_off'
  when last_notification is null or last_notification<cutoff then 'no_notifications'
  else 'ok' end;
 return jsonb_build_object('status',status,'last_heartbeat_at',beat.last_seen_at,
  'last_notification_at',last_notification,'listener_enabled',beat.listener_enabled);
end;
$$;

revoke all on function public.record_device_heartbeat(text,boolean,text) from public,anon;
revoke all on function public.notification_collection_status() from public,anon;
grant execute on function public.record_device_heartbeat(text,boolean,text) to authenticated;
grant execute on function public.notification_collection_status() to authenticated;
