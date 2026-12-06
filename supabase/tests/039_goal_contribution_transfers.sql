begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','39393939-0000-4000-8000-000000000001',true);
do $$
declare
 living uuid:=public.create_krw_payment_account('이체 테스트 생활비','asset');
 savings uuid:=public.create_krw_payment_account('이체 테스트 저축','asset');
 card uuid:=public.create_krw_payment_account('이체 테스트 카드','liability');
 today date:=(now() at time zone 'Asia/Seoul')::date;
 request uuid:=gen_random_uuid();
 goal uuid; result jsonb; replay jsonb; ws jsonb; row jsonb; input jsonb; transfer uuid; plain uuid;
begin
 perform public.record_account_opening_balance(living,'2000000','2024-01-01T00:00:00Z');
 perform public.record_account_opening_balance(savings,'100000','2024-01-01T00:00:00Z');
 goal:=(public.create_savings_goal(jsonb_build_object('request_id',gen_random_uuid(),'name','여행','target_minor','1000000',
  'target_date',null,'account_id',savings))->>'goal_id')::uuid;

 -- Saving with a source account posts one own transfer living → savings, and replays without a second one.
 input:=jsonb_build_object('request_id',request,'goal_id',goal,'amount_minor','300000','contributed_on',today,
  'note','월 저축','transfer_account_id',living);
 result:=public.record_goal_contribution(input);
 transfer:=(result->>'transfer_id')::uuid;
 if transfer is null or result->>'saved_minor'<>'300000' then raise exception 'TRANSFER_CONTRIBUTION %',result; end if;
 replay:=public.record_goal_contribution(input);
 if not (replay->>'replayed')::boolean or (replay->>'transfer_id')::uuid<>transfer then raise exception 'TRANSFER_REPLAY %',replay; end if;
 if (select count(*) from public.transactions where kind='own_transfer')<>1 then raise exception 'TRANSFER_DUPLICATED'; end if;
 if (select balance_minor from public.list_account_balances() where id=living)<>'1700000'
  or (select balance_minor from public.list_account_balances() where id=savings)<>'400000' then
  raise exception 'TRANSFER_BALANCES'; end if;
 begin
  perform public.record_goal_contribution(input||jsonb_build_object('transfer_account_id',null));
  raise exception 'EXPECTED_TRANSFER_REPLAY_CONFLICT';
 exception when unique_violation then if sqlerrm<>'GOAL_REQUEST_CONFLICT' then raise; end if; end;

 -- Invalid partner accounts: the goal's own account, a card, a foreign uuid.
 begin
  perform public.record_goal_contribution(input||jsonb_build_object('request_id',gen_random_uuid(),'transfer_account_id',savings));
  raise exception 'EXPECTED_SAME_ACCOUNT_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'GOAL_TRANSFER_ACCOUNT_INVALID' then raise; end if; end;
 begin
  perform public.record_goal_contribution(input||jsonb_build_object('request_id',gen_random_uuid(),'transfer_account_id',card));
  raise exception 'EXPECTED_CARD_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'GOAL_TRANSFER_ACCOUNT_INVALID' then raise; end if; end;
 begin
  perform public.record_goal_contribution(input||jsonb_build_object('request_id',gen_random_uuid(),'transfer_account_id',gen_random_uuid()));
  raise exception 'EXPECTED_UNKNOWN_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'GOAL_TRANSFER_ACCOUNT_INVALID' then raise; end if; end;
 begin
  perform public.record_goal_contribution(input||jsonb_build_object('request_id',gen_random_uuid(),'transfer_account_id',123));
  raise exception 'EXPECTED_BAD_TYPE_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;

 -- Withdrawing to an account moves the money back savings → living; an earlier day is booked on that day.
 result:=public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','-50000',
  'contributed_on',today-1,'transfer_account_id',living));
 if result->>'saved_minor'<>'250000' then raise exception 'WITHDRAW_TRANSFER %',result; end if;
 if ((select occurred_at from public.transactions where id=(result->>'transfer_id')::uuid) at time zone 'Asia/Seoul')::date<>today-1 then
  raise exception 'WITHDRAW_DAY'; end if;
 if (select balance_minor from public.list_account_balances() where id=living)<>'1750000' then raise exception 'WITHDRAW_BALANCE'; end if;

 -- Without a partner account nothing is posted, as before.
 result:=public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','10000','contributed_on',today));
 plain:=(result->>'contribution_id')::uuid;
 if result->'transfer_id'<>'null'::jsonb or (select count(*) from public.transactions where kind='own_transfer')<>2 then
  raise exception 'PLAIN_CONTRIBUTION %',result; end if;

 ws:=public.goals_workspace(today);
 if jsonb_array_length(ws->'contributions')<>3 then raise exception 'WORKSPACE_COUNT'; end if;
 select r into row from jsonb_array_elements(ws->'contributions') r where r->>'amount_minor'='300000';
 if row->>'transfer_id'<>transfer::text or row->>'transfer_account_id'<>living::text then raise exception 'WORKSPACE_SAVE_ROW %',row; end if;
 select r into row from jsonb_array_elements(ws->'contributions') r where r->>'amount_minor'='-50000';
 if row->>'transfer_account_id'<>living::text then raise exception 'WORKSPACE_WITHDRAW_ROW %',row; end if;
 select r into row from jsonb_array_elements(ws->'contributions') r where r->>'id'=plain::text;
 if row->'transfer_id'<>'null'::jsonb or row->'transfer_account_id'<>'null'::jsonb then raise exception 'WORKSPACE_PLAIN_ROW %',row; end if;
 if (select count(*) from public.audit_logs where entity_type='savings_goal' and entity_id=goal and details ? 'transfer_id')<>3 then
  raise exception 'TRANSFER_AUDIT'; end if;

 perform set_config('request.jwt.claim.sub','39393939-0000-4000-8000-000000000002',true);
 begin
  perform public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','1',
   'contributed_on',today,'transfer_account_id',living));
  raise exception 'EXPECTED_FOREIGN_GOAL_REJECTED';
 exception when no_data_found then if sqlerrm<>'GOAL_NOT_FOUND' then raise; end if; end;
end $$;
set constraints all immediate;
rollback;
