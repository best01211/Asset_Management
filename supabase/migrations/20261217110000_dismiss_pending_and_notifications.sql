-- 기록하지 않기: the user leaves out a captured payment that is not a real expense (a card check, a cancelled
-- authorization), or a notification that needs no transaction. Nothing is deleted and nothing is posted.

alter table public.notification_events add column dismissed_at timestamptz;

-- list_notification_recovery runs as the caller and reads this table; its own migration left the grant to
-- the project's default privileges. Row level security still limits it to the owner's rows.
grant select on public.bank_movements to authenticated;

create function public.dismiss_pending_transaction(p_pending_id uuid,p_expected_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 draft public.pending_transactions%rowtype;
 next_version integer;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_pending_id is null or coalesce(p_expected_version,0)<1 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 -- Lock this row and any suspected duplicates of it in ID order, as review_pending_duplicate does.
 perform 1 from public.pending_transactions
 where user_id=uid and (id=p_pending_id or duplicate_of_pending_id=p_pending_id) order by id for update;
 select * into draft from public.pending_transactions where user_id=uid and id=p_pending_id;
 if not found then raise exception 'PENDING_NOT_FOUND' using errcode='P0002'; end if;
 if draft.version<>p_expected_version or draft.status<>'pending_review' then
  raise exception 'STALE_OR_NOT_REVIEWABLE' using errcode='P0001';
 end if;

 update public.pending_transactions set status='dismissed',version=version+1,updated_at=now()
 where user_id=uid and id=draft.id returning version into next_version;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'pending_transaction',draft.id,'dismiss',jsonb_build_object(
  'previous_status',draft.status,'status','dismissed','version',next_version));

 -- A suspected duplicate of a payment that is not recorded is no longer a duplicate: review it on its own.
 with released as (
  update public.pending_transactions
  set status='pending_review',duplicate_of_pending_id=null,version=version+1,updated_at=now()
  where user_id=uid and duplicate_of_pending_id=draft.id and status='duplicate_suspected'
  returning id,version
 )
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 select uid,'pending_transaction',r.id,'duplicate_keep',jsonb_build_object(
  'previous_status','duplicate_suspected','status','pending_review','previous_reference_id',draft.id,
  'reference_id',null,'version',r.version) from released r;

 return jsonb_build_object('status','dismissed','version',next_version);
end;
$$;

create function public.dismiss_notification_event(p_event_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 event_row public.notification_events%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_event_id is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select * into event_row from public.notification_events where user_id=uid and id=p_event_id for update;
 if not found then raise exception 'NOTIFICATION_EVENT_NOT_FOUND' using errcode='P0002'; end if;
 if exists (select 1 from public.pending_transactions p where p.user_id=uid and p.notification_event_id=event_row.id)
  or exists (select 1 from public.bank_movements b where b.user_id=uid and b.notification_event_id=event_row.id) then
  raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
 end if;
 if event_row.dismissed_at is null then
  update public.notification_events set dismissed_at=now() where user_id=uid and id=event_row.id;
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(uid,'notification_event',event_row.id,'dismiss',jsonb_build_object('error_code',event_row.parse_error_code));
 end if;
 return jsonb_build_object('status','dismissed');
end;
$$;

-- As before, without the notifications the user dismissed.
create or replace function public.list_notification_recovery(
 p_before_received_at timestamptz default null,p_before_id uuid default null,p_limit integer default 50
) returns table (event_id uuid,device_event_id text,source_package text,received_at timestamptz,
 status text,error_code text)
language plpgsql stable set search_path = '' as $$
declare uid uuid := auth.uid();
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if (p_before_received_at is null) <> (p_before_id is null)
  or p_limit is null or p_limit not between 1 and 101 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 return query
 select e.id,e.device_event_id,e.source_package,e.received_at,
  case when e.parse_error_code is null then 'received' else 'parse_failed' end,
  e.parse_error_code
 from public.notification_events e
 where e.user_id=uid and e.dismissed_at is null
  and (p_before_id is null or (e.received_at,e.id)<(p_before_received_at,p_before_id))
  and not exists (
   select 1 from public.pending_transactions p where p.user_id=uid and p.notification_event_id=e.id)
  and not exists (
   select 1 from public.bank_movements b where b.user_id=uid and b.notification_event_id=e.id)
 order by e.received_at desc,e.id desc
 limit p_limit;
end;
$$;

revoke all on function public.dismiss_pending_transaction(uuid,integer) from public,anon;
revoke all on function public.dismiss_notification_event(uuid) from public,anon;
grant execute on function public.dismiss_pending_transaction(uuid,integer) to authenticated;
grant execute on function public.dismiss_notification_event(uuid) to authenticated;
