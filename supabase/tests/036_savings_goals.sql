begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','36363636-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('저축 통장','asset');
 card uuid:=public.create_krw_payment_account('저축 테스트 카드','liability');
 interest uuid:=public.create_krw_expense_category('목표 테스트 이자');
 request uuid:=gen_random_uuid();
 today date:=(now() at time zone 'Asia/Seoul')::date;
 input jsonb; created jsonb; goal uuid; result jsonb; ws jsonb; loan jsonb; spent jsonb;
begin
 perform public.record_account_opening_balance(bank,'5000000','2024-01-01T00:00:00Z');
 input:=jsonb_build_object('request_id',request,'name','비상금','target_minor','3000000','target_date',null,
  'account_id',bank,'initial_minor','500000');
 created:=public.create_savings_goal(input);
 goal:=(created->>'goal_id')::uuid;
 if (created->>'replayed')::boolean or not (public.create_savings_goal(input)->>'replayed')::boolean then raise exception 'GOAL_NOT_IDEMPOTENT'; end if;
 begin
  perform public.create_savings_goal(input||'{"target_minor":"4000000"}');
  raise exception 'EXPECTED_GOAL_CONFLICT';
 exception when unique_violation then if sqlerrm<>'GOAL_REQUEST_CONFLICT' then raise; end if; end;
 begin
  perform public.create_savings_goal(input||jsonb_build_object('request_id',gen_random_uuid(),'name','비상금 '));
  raise exception 'EXPECTED_NAME_TAKEN';
 exception when unique_violation then if sqlerrm<>'GOAL_NAME_TAKEN' then raise; end if; end;
 begin
  perform public.create_savings_goal(input||jsonb_build_object('request_id',gen_random_uuid(),'name','카드 목표','account_id',card));
  raise exception 'EXPECTED_CARD_ACCOUNT_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'GOAL_ACCOUNT_INVALID' then raise; end if; end;
 begin
  perform public.create_savings_goal(input||jsonb_build_object('request_id',gen_random_uuid(),'name','지난 목표','target_date','2020-01-01'));
  raise exception 'EXPECTED_PAST_TARGET_REJECTED';
 exception when invalid_parameter_value then null; end;

 -- Contributions: idempotent, conflicts, withdrawals limited to the saved amount, no future dates.
 result:=public.record_goal_contribution(jsonb_build_object('request_id',request,'goal_id',goal,'amount_minor','300000',
  'contributed_on',today,'note','12월 저축'));
 if result->>'saved_minor'<>'800000' then raise exception 'SAVED_AFTER_CONTRIBUTION %',result; end if;
 if not (public.record_goal_contribution(jsonb_build_object('request_id',request,'goal_id',goal,'amount_minor','300000',
  'contributed_on',today,'note','12월 저축'))->>'replayed')::boolean then raise exception 'CONTRIBUTION_NOT_IDEMPOTENT'; end if;
 begin
  perform public.record_goal_contribution(jsonb_build_object('request_id',request,'goal_id',goal,'amount_minor','300001',
   'contributed_on',today,'note','12월 저축'));
  raise exception 'EXPECTED_CONTRIBUTION_CONFLICT';
 exception when unique_violation then if sqlerrm<>'GOAL_REQUEST_CONFLICT' then raise; end if; end;
 begin
  perform public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','-800001',
   'contributed_on',today));
  raise exception 'EXPECTED_WITHDRAWAL_LIMIT';
 exception when invalid_parameter_value then if sqlerrm<>'GOAL_WITHDRAWAL_EXCEEDS_SAVED' then raise; end if; end;
 begin
  perform public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','1',
   'contributed_on',today+1));
  raise exception 'EXPECTED_FUTURE_REJECTED';
 exception when invalid_parameter_value then null; end;
 result:=public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','-100000',
  'contributed_on',today));
 if result->>'saved_minor'<>'700000' then raise exception 'SAVED_AFTER_WITHDRAWAL %',result; end if;

 -- Updates are versioned; a finished goal takes no more contributions and frees its name.
 begin
  perform public.update_savings_goal(jsonb_build_object('goal_id',goal,'expected_version','2','name','비상금',
   'target_minor','3000000','target_date',null,'status','active'));
  raise exception 'EXPECTED_VERSION_CONFLICT';
 exception when serialization_failure then if sqlerrm<>'GOAL_VERSION_CONFLICT' then raise; end if; end;
 result:=public.update_savings_goal(jsonb_build_object('goal_id',goal,'expected_version','1','name','비상금',
  'target_minor','2500000','target_date',(today+365)::text,'status','active'));
 if (result->>'version')::int<>2 then raise exception 'GOAL_VERSION_NOT_BUMPED'; end if;
 perform public.update_savings_goal(jsonb_build_object('goal_id',goal,'expected_version','2','name','비상금',
  'target_minor','2500000','target_date',(today+365)::text,'status','closed'));
 begin
  perform public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','1','contributed_on',today));
  raise exception 'EXPECTED_CLOSED_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'GOAL_NOT_ACTIVE' then raise; end if; end;
 perform public.create_savings_goal(jsonb_build_object('request_id',gen_random_uuid(),'name','비상금','target_minor','1000000',
  'account_id',bank));

 -- Plan settings use optimistic versions starting at 0.
 if (public.save_savings_settings('3500000',0)->>'version')::int<>1 then raise exception 'SETTINGS_FIRST_VERSION'; end if;
 begin
  perform public.save_savings_settings('3600000',0);
  raise exception 'EXPECTED_SETTINGS_CONFLICT';
 exception when serialization_failure then if sqlerrm<>'SETTINGS_VERSION_CONFLICT' then raise; end if; end;

 -- Ledger spending per Seoul month comes from expense accounts (here: loan interest).
 loan:=public.register_loan(jsonb_build_object('request_id',gen_random_uuid(),'name','목표 테스트 대출','original_principal_minor','1000000',
  'balance_minor','1000000','balance_at',(date_trunc('month',now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul')::text,
  'annual_rate','6','method','bullet','start_date',to_char(date_trunc('month',now() at time zone 'Asia/Seoul'),'YYYY-MM-DD'),
  'term_months',12,'payment_day',1,'repayment_account_id',bank,'interest_category_id',interest));
 perform public.record_loan_payment(jsonb_build_object('request_id',gen_random_uuid(),'loan_id',loan->>'loan_id',
  'paid_at',now()::text,'principal_minor','0','interest_minor','5000'));

 ws:=public.goals_workspace(today);
 if jsonb_array_length(ws->'goals')<>2 or ws->'goals'->1->>'status'<>'closed' or ws->'goals'->1->>'saved_minor'<>'700000' then
  raise exception 'WORKSPACE_GOALS %',ws->'goals'; end if;
 if jsonb_array_length(ws->'contributions')<>3 then raise exception 'WORKSPACE_CONTRIBUTIONS'; end if;
 if ws->'settings'->>'monthly_income_minor'<>'3500000' or (ws->'settings'->>'version')::int<>1 then raise exception 'WORKSPACE_SETTINGS'; end if;
 if jsonb_array_length(ws->'accounts')<>1 or ws->'accounts'->0->>'id'<>bank::text then raise exception 'WORKSPACE_ACCOUNTS %',ws->'accounts'; end if;
 spent:=ws->'spending';
 if jsonb_array_length(spent)<>12 or spent->11->>'month'<>to_char(today,'YYYY-MM') or spent->11->>'amount_minor'<>'5000'
  or spent->10->>'amount_minor'<>'0' then raise exception 'WORKSPACE_SPENDING %',spent; end if;
 if (select count(*) from public.audit_logs where entity_type='savings_goal' and entity_id=goal)<>5 then raise exception 'GOAL_AUDIT'; end if;

 begin
  update public.savings_goals set target_minor=1;
  if found then raise exception 'EXPECTED_GOAL_READ_ONLY'; end if;
 exception when insufficient_privilege then null; end;
 begin
  delete from public.goal_contributions;
  if found then raise exception 'EXPECTED_CONTRIBUTIONS_READ_ONLY'; end if;
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','36363636-0000-4000-8000-000000000002',true);
 ws:=public.goals_workspace(today);
 if jsonb_array_length(ws->'goals')<>0 or jsonb_array_length(ws->'contributions')<>0 or ws->'settings' is distinct from 'null'::jsonb and ws->'settings' is not null then
  raise exception 'USER_ISOLATION %',ws; end if;
 begin
  perform public.record_goal_contribution(jsonb_build_object('request_id',gen_random_uuid(),'goal_id',goal,'amount_minor','1','contributed_on',today));
  raise exception 'EXPECTED_FOREIGN_GOAL_REJECTED';
 exception when no_data_found then if sqlerrm<>'GOAL_NOT_FOUND' then raise; end if; end;
end $$;
set constraints all immediate;
rollback;
