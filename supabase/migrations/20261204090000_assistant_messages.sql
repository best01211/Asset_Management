-- Q14, Q28: the AI finance assistant keeps one running conversation per user so it continues across devices.
-- Messages hold the question, the answer text and the number cards the app computed from the ledger.
-- Nothing here touches the ledger. Messages are written only by save_assistant_turn and removed by clear_assistant_messages.

create table public.assistant_messages (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 request_id uuid not null,
 role text not null check (role in ('user','assistant')),
 content text not null check (length(content) between 1 and 4000),
 cards jsonb not null default '[]'::jsonb check (jsonb_typeof(cards)='array' and pg_column_size(cards)<=32768),
 created_at timestamptz not null default now(),
 unique(user_id,request_id,role)
);
create index assistant_messages_time_idx on public.assistant_messages(user_id,created_at);

alter table public.assistant_messages enable row level security;
revoke all on public.assistant_messages from public,anon,authenticated;
grant select on public.assistant_messages to authenticated;
create policy assistant_messages_owner_read on public.assistant_messages for select to authenticated using ((select auth.uid())=user_id);

-- Saves a question and its answer together. Replaying the same request returns the saved turn unchanged.
-- Only the latest 200 messages are kept.
create function public.save_assistant_turn(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 uid uuid := auth.uid();
 request uuid;
 question text;
 answer text;
 card_list jsonb := coalesce(p->'cards','[]'::jsonb);
 asked_at timestamptz := clock_timestamp();
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 question := case when jsonb_typeof(p->'question')='string' then trim(p->>'question') end;
 answer := case when jsonb_typeof(p->'answer')='string' then trim(p->>'answer') end;
 if request is null or question is null or length(question) not between 1 and 1000 or answer is null or length(answer) not between 1 and 4000
  or jsonb_typeof(card_list)<>'array' or jsonb_array_length(card_list)>8 or pg_column_size(card_list)>32768 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('assistant:' || uid::text,0));
 if exists (select 1 from public.assistant_messages where user_id=uid and request_id=request) then
  return jsonb_build_object('request_id',request,'replayed',true);
 end if;
 insert into public.assistant_messages(user_id,request_id,role,content,cards,created_at)
 values(uid,request,'user',question,'[]'::jsonb,asked_at),(uid,request,'assistant',answer,card_list,asked_at+interval '1 microsecond');
 delete from public.assistant_messages where user_id=uid and id in (
  select id from public.assistant_messages where user_id=uid order by created_at desc,role offset 200);
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'assistant',request,'turn',jsonb_build_object('cards',jsonb_array_length(card_list)));
 return jsonb_build_object('request_id',request,'replayed',false);
end;
$$;

-- "New conversation": removes every message of the caller.
create function public.clear_assistant_messages() returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid := auth.uid(); removed integer;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 perform pg_advisory_xact_lock(hashtextextended('assistant:' || uid::text,0));
 delete from public.assistant_messages where user_id=uid;
 get diagnostics removed = row_count;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'assistant',uid,'clear',jsonb_build_object('messages',removed));
 return jsonb_build_object('removed',removed);
end;
$$;

-- The latest 40 messages, oldest first, and how many questions were asked today (Seoul day) for the daily limit.
create function public.assistant_workspace() returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
  'messages',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'request_id',m.request_id,'role',m.role,'content',m.content,
    'cards',m.cards,'created_at',m.created_at) order by m.created_at,m.role desc)
   from (select * from public.assistant_messages where user_id=(select auth.uid()) order by created_at desc,role limit 40) m),'[]'),
  'asked_today',(select count(*) from public.assistant_messages where user_id=(select auth.uid()) and role='user'
   and created_at>=date_trunc('day',statement_timestamp() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul'))
$$;

revoke all on function public.save_assistant_turn(jsonb),public.clear_assistant_messages(),public.assistant_workspace() from public,anon;
grant execute on function public.save_assistant_turn(jsonb),public.clear_assistant_messages(),public.assistant_workspace() to authenticated;
