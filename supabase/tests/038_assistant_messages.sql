begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','38383838-0000-4000-8000-000000000001',true);
do $$
declare
 request uuid := gen_random_uuid();
 input jsonb; saved jsonb; ws jsonb; cleared jsonb;
begin
 input := jsonb_build_object('request_id',request,'question','지난달 외식비 얼마야?','answer','11월 외식비는 412,000원입니다.',
  'cards',jsonb_build_array(jsonb_build_object('kind','metric','label','11월 외식','amount','412000')));
 saved := public.save_assistant_turn(input);
 if (saved->>'replayed')::boolean then raise exception 'FIRST_SAVE_REPLAYED'; end if;
 saved := public.save_assistant_turn(input || '{"answer":"다른 답"}');
 if not (saved->>'replayed')::boolean then raise exception 'TURN_NOT_IDEMPOTENT'; end if;
 if (select content from public.assistant_messages where role='assistant')<>'11월 외식비는 412,000원입니다.' then
  raise exception 'REPLAY_CHANGED_ANSWER'; end if;

 ws := public.assistant_workspace();
 if jsonb_array_length(ws->'messages')<>2 or ws->'messages'->0->>'role'<>'user' or ws->'messages'->1->>'role'<>'assistant'
  or ws->'messages'->1->'cards'->0->>'amount'<>'412000' or (ws->>'asked_today')::int<>1 then raise exception 'WORKSPACE %',ws; end if;

 begin
  perform public.save_assistant_turn(jsonb_build_object('request_id',gen_random_uuid(),'question','','answer','x'));
  raise exception 'EXPECTED_EMPTY_QUESTION_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_assistant_turn(jsonb_build_object('request_id',gen_random_uuid(),'question','q','answer','a','cards','{}'::jsonb));
  raise exception 'EXPECTED_CARD_OBJECT_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_assistant_turn(jsonb_build_object('request_id',gen_random_uuid(),'question','q','answer','a',
   'cards',(select jsonb_agg(jsonb_build_object('kind','metric')) from generate_series(1,9))));
  raise exception 'EXPECTED_TOO_MANY_CARDS_REJECTED';
 exception when invalid_parameter_value then null; end;

 -- Only the latest 200 messages (100 turns) are kept.
 for i in 1..101 loop
  perform public.save_assistant_turn(jsonb_build_object('request_id',gen_random_uuid(),'question','질문 '||i,'answer','답 '||i));
  -- Turns are ordered by clock time; keep them apart on clocks coarser than a microsecond (Windows).
  perform pg_sleep(0.002);
 end loop;
 if (select count(*) from public.assistant_messages)<>200 or exists (select 1 from public.assistant_messages where request_id=request)
  then raise exception 'PRUNE %',(select count(*) from public.assistant_messages); end if;
 ws := public.assistant_workspace();
 if jsonb_array_length(ws->'messages')<>40 or ws->'messages'->39->>'content'<>'답 101' then raise exception 'LATEST_WINDOW'; end if;

 begin
  update public.assistant_messages set content='바꿈';
  raise exception 'EXPECTED_DIRECT_UPDATE_BLOCKED';
 exception when insufficient_privilege then null; end;
 begin
  insert into public.assistant_messages(user_id,request_id,role,content) values(auth.uid(),gen_random_uuid(),'user','직접');
  raise exception 'EXPECTED_DIRECT_INSERT_BLOCKED';
 exception when insufficient_privilege then null; end;

 cleared := public.clear_assistant_messages();
 if (cleared->>'removed')::int<>200 or exists (select 1 from public.assistant_messages) then raise exception 'CLEAR %',cleared; end if;
 if (select count(*) from public.audit_logs where entity_type='assistant')<>103 then
  raise exception 'AUDIT %',(select count(*) from public.audit_logs where entity_type='assistant'); end if;
 perform public.save_assistant_turn(jsonb_build_object('request_id',gen_random_uuid(),'question','남는 질문','answer','남는 답'));
end;
$$;

select set_config('request.jwt.claim.sub','38383838-0000-4000-8000-000000000002',true);
do $$
begin
 if exists (select 1 from public.assistant_messages) or jsonb_array_length(public.assistant_workspace()->'messages')<>0
  then raise exception 'ASSISTANT_NOT_ISOLATED'; end if;
 if (public.clear_assistant_messages()->>'removed')::int<>0 then raise exception 'CLEARED_OTHER_USER'; end if;
end;
$$;
select set_config('request.jwt.claim.sub','38383838-0000-4000-8000-000000000001',true);
do $$
begin
 if (select count(*) from public.assistant_messages)<>2 then raise exception 'OTHER_USER_CLEAR_LEAKED'; end if;
end;
$$;
rollback;
