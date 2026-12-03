begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','37373737-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('급여 통장','asset');
 card uuid:=public.create_krw_payment_account('수입 테스트 카드','liability');
 salary uuid; interest uuid; spend uuid;
 request uuid:=gen_random_uuid();
 input jsonb; created jsonb; again jsonb; income uuid; tx uuid; acct uuid; plan jsonb; plan_id uuid; ws jsonb; closing jsonb; reversed jsonb;
begin
 perform public.initialize_category_catalog();
 select id into salary from public.categories where system_key='work/1';
 select id into interest from public.categories where system_key='investment/1';
 spend:=public.create_krw_expense_category('수입 테스트 지출');
 perform public.record_account_opening_balance(bank,'100000','2024-01-01T00:00:00Z');

 input:=jsonb_build_object('request_id',request,'category_id',salary,'account_id',bank,'amount_minor','3000000',
  'received_at','2024-02-25T01:00:00Z','payer','테스트 회사','memo','2월 급여');
 created:=public.record_income(input);
 income:=(created->>'income_id')::uuid; tx:=(created->>'transaction_id')::uuid;
 again:=public.record_income(input);
 if (created->>'replayed')::boolean or not (again->>'replayed')::boolean or again->>'income_id'<>created->>'income_id' then
  raise exception 'INCOME_NOT_IDEMPOTENT'; end if;
 begin
  perform public.record_income(input||'{"amount_minor":"3000001"}');
  raise exception 'EXPECTED_INCOME_CONFLICT';
 exception when unique_violation then if sqlerrm<>'INCOME_REQUEST_CONFLICT' then raise; end if; end;
 begin
  perform public.record_income(input||jsonb_build_object('request_id',gen_random_uuid(),'account_id',card));
  raise exception 'EXPECTED_CARD_DEPOSIT_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INCOME_ACCOUNT_INVALID' then raise; end if; end;
 begin
  perform public.record_income(input||jsonb_build_object('request_id',gen_random_uuid(),'category_id',spend));
  raise exception 'EXPECTED_EXPENSE_CATEGORY_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INCOME_CATEGORY_INVALID' then raise; end if; end;
 begin
  perform public.record_income(input||jsonb_build_object('request_id',gen_random_uuid(),'received_at',now()+interval '1 day'));
  raise exception 'EXPECTED_FUTURE_REJECTED';
 exception when invalid_parameter_value then null; end;

 -- The receipt is a balanced ledger posting: bank up, income account (named after the category) credited.
 select account_id into acct from public.income_category_accounts where category_id=salary;
 if (select name||kind from public.financial_accounts where id=acct)<>'급여income' then raise exception 'INCOME_ACCOUNT_NOT_CREATED'; end if;
 if (select kind from public.transactions where id=tx)<>'income' then raise exception 'INCOME_KIND'; end if;
 if (select balance from public.calculate_account_balance(bank,now()))<>3100000 then raise exception 'BANK_NOT_CREDITED'; end if;
 perform public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',interest,'account_id',bank,
  'amount_minor','1200','received_at','2024-02-28T01:00:00Z'));
 if (select count(*) from public.income_category_accounts)<>2 then raise exception 'INCOME_ACCOUNTS'; end if;

 closing:=public.calculate_monthly_closing_snapshot('2024-02-01');
 if (select sum((i->>'amount_minor')::bigint) from jsonb_array_elements(closing->'income') i)<>3001200 then
  raise exception 'CLOSING_INCOME %',closing->'income'; end if;

 -- Recurring salary: one receipt per month; a reversed receipt frees the month again.
 plan:=public.save_recurring_income(jsonb_build_object('request_id',gen_random_uuid(),'name','월급','category_id',salary,'account_id',bank,
  'amount_minor','3000000','day_of_month',25,'starts_on','2024-03-01'));
 plan_id:=(plan->>'id')::uuid;
 begin
  perform public.save_recurring_income(jsonb_build_object('request_id',gen_random_uuid(),'name','월급','category_id',salary,'account_id',bank,
   'amount_minor','1','day_of_month',10,'starts_on','2024-03-01'));
  raise exception 'EXPECTED_NAME_TAKEN';
 exception when unique_violation then if sqlerrm<>'RECURRING_INCOME_NAME_TAKEN' then raise; end if; end;
 created:=public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',salary,'account_id',bank,
  'amount_minor','3000000','received_at','2024-03-25T01:00:00Z','recurring_id',plan_id,'recurring_month','2024-03-01'));
 begin
  perform public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',salary,'account_id',bank,
   'amount_minor','3000000','received_at','2024-03-26T01:00:00Z','recurring_id',plan_id,'recurring_month','2024-03-01'));
  raise exception 'EXPECTED_ALREADY_RECEIVED';
 exception when unique_violation then if sqlerrm<>'INCOME_ALREADY_RECEIVED' then raise; end if; end;
 begin
  perform public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',salary,'account_id',bank,
   'amount_minor','3000000','received_at','2024-02-26T01:00:00Z','recurring_id',plan_id,'recurring_month','2024-02-01'));
  raise exception 'EXPECTED_BEFORE_START';
 exception when invalid_parameter_value then null; end;

 request:=gen_random_uuid();
 reversed:=public.reverse_income(jsonb_build_object('request_id',request,'income_id',created->>'income_id','reason','금액 착오'));
 if not (public.reverse_income(jsonb_build_object('request_id',request,'income_id',created->>'income_id','reason','금액 착오'))->>'replayed')::boolean
 then raise exception 'REVERSAL_NOT_IDEMPOTENT'; end if;
 begin
  perform public.reverse_income(jsonb_build_object('request_id',gen_random_uuid(),'income_id',created->>'income_id','reason','다시'));
  raise exception 'EXPECTED_ALREADY_REVERSED';
 exception when unique_violation then if sqlerrm<>'INCOME_ALREADY_REVERSED' then raise; end if; end;
 if (select occurred_at from public.transactions where id=(reversed->>'transaction_id')::uuid)<>'2024-03-25T01:00:00Z' then
  raise exception 'REVERSAL_DATE'; end if;
 if (select balance from public.calculate_account_balance(bank,now()))<>3101200 then raise exception 'REVERSAL_BALANCE'; end if;
 closing:=public.calculate_monthly_closing_snapshot('2024-03-01');
 if coalesce((select sum((i->>'amount_minor')::bigint) from jsonb_array_elements(closing->'income') i),0)<>0 then
  raise exception 'REVERSED_INCOME_COUNTED'; end if;
 perform public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',salary,'account_id',bank,
  'amount_minor','2900000','received_at','2024-03-25T02:00:00Z','recurring_id',plan_id,'recurring_month','2024-03-01'));

 begin
  perform public.save_recurring_income(jsonb_build_object('id',plan_id,'expected_version','2','name','월급','category_id',salary,
   'account_id',bank,'amount_minor','3100000','day_of_month',25));
  raise exception 'EXPECTED_VERSION_CONFLICT';
 exception when serialization_failure then if sqlerrm<>'RECURRING_INCOME_VERSION_CONFLICT' then raise; end if; end;
 plan:=public.save_recurring_income(jsonb_build_object('id',plan_id,'expected_version','1','name','월급','category_id',salary,
  'account_id',bank,'amount_minor','3100000','day_of_month',24,'active',false));
 if plan->>'version'<>'2' or plan->>'amount_minor'<>'3100000' or (plan->>'active')::boolean then raise exception 'RECURRING_UPDATE %',plan; end if;

 ws:=public.income_workspace('2024-03-01');
 if jsonb_array_length(ws->'records')<>4 or jsonb_array_length(ws->'recurring')<>1
  or exists (select 1 from jsonb_array_elements(ws->'accounts') a where a->>'id'=card::text)
  or jsonb_array_length(ws->'categories')<>16 then raise exception 'WORKSPACE %',ws; end if;
 if (select count(*) from jsonb_array_elements(ws->'records') r where (r->>'reversed')::boolean and r->>'reversal_reason'='금액 착오')<>1
 then raise exception 'WORKSPACE_REVERSAL'; end if;
 if (select count(*) from public.audit_logs where entity_type in ('income','recurring_income'))<>7 then
  raise exception 'AUDIT %',(select count(*) from public.audit_logs where entity_type in ('income','recurring_income')); end if;

 begin
  update public.income_records set amount_minor=1 where id=income;
  raise exception 'EXPECTED_DIRECT_UPDATE_BLOCKED';
 exception when insufficient_privilege then null; end;
 begin
  delete from public.income_reversals;
  raise exception 'EXPECTED_DIRECT_DELETE_BLOCKED';
 exception when insufficient_privilege then null; end;
 begin
  insert into public.ledger_entries(user_id,transaction_id,account_id,side,amount_minor,currency)
  values(auth.uid(),tx,bank,'debit',1,'KRW');
  raise exception 'EXPECTED_LEDGER_IMMUTABLE';
 exception when insufficient_privilege then null; end;
end;
$$;

select set_config('request.jwt.claim.sub','37373737-0000-4000-8000-000000000002',true);
do $$
begin
 if exists (select 1 from public.income_records) or exists (select 1 from public.recurring_incomes)
  or jsonb_array_length(public.income_workspace('2024-03-01')->'records')<>0 then raise exception 'INCOME_NOT_ISOLATED'; end if;
 begin
  perform public.reverse_income(jsonb_build_object('request_id',gen_random_uuid(),'income_id',
   gen_random_uuid(),'reason','남의 수입'));
  raise exception 'EXPECTED_NOT_FOUND';
 exception when no_data_found then if sqlerrm<>'INCOME_NOT_FOUND' then raise; end if; end;
end;
$$;
rollback;
