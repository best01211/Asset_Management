begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','41414141-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('조건 테스트 통장','asset');
 interest uuid:=public.create_krw_expense_category('조건 테스트 이자');
 loan uuid; saved jsonb; ws jsonb; row jsonb; input jsonb;
begin
 perform public.record_account_opening_balance(bank,'5000000','2024-01-01T00:00:00Z');
 loan:=(public.register_loan(jsonb_build_object('request_id',gen_random_uuid(),'name','주택담보대출','lender','테스트 은행',
  'original_principal_minor','100000000','balance_minor','100000000','balance_at','2024-03-01T00:00:00Z','annual_rate','4.2',
  'method','equal_payment','start_date','2024-03-01','term_months',360,'payment_day',25,'repayment_account_id',bank,
  'interest_category_id',interest))->>'loan_id')::uuid;

 -- Defaults before anything is saved.
 ws:=public.asset_workspace();
 row:=ws->'loans'->0;
 if (row->>'grace_months')::int<>0 or row->>'prepayment_fee_rate'<>'0' or row->'rate_changes'<>'[]'::jsonb
  or (row->>'conditions_version')::int<>0 then raise exception 'DEFAULT_CONDITIONS %',row; end if;

 input:=jsonb_build_object('loan_id',loan,'expected_version','0','grace_months','12','prepayment_fee_rate','1.2','prepayment_fee_months','36',
  'rate_changes',jsonb_build_array(jsonb_build_object('effective_on','2026-03-01','annual_rate','4.8'),
   jsonb_build_object('effective_on','2025-03-01','annual_rate','3.9')));
 saved:=public.save_loan_conditions(input);
 if (saved->>'version')::int<>1 or saved->'rate_changes'->0->>'effective_on'<>'2025-03-01' then raise exception 'SAVE %',saved; end if;
 begin
  perform public.save_loan_conditions(input);
  raise exception 'EXPECTED_VERSION_CONFLICT';
 exception when serialization_failure then if sqlerrm<>'LOAN_CONDITIONS_VERSION_CONFLICT' then raise; end if; end;
 saved:=public.save_loan_conditions(input||jsonb_build_object('expected_version','1','grace_months','6'));
 if (saved->>'version')::int<>2 then raise exception 'SECOND_SAVE %',saved; end if;

 -- Invalid terms.
 begin
  perform public.save_loan_conditions(input||jsonb_build_object('expected_version','2','grace_months','360'));
  raise exception 'EXPECTED_GRACE_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'LOAN_GRACE_TOO_LONG' then raise; end if; end;
 begin
  perform public.save_loan_conditions(input||jsonb_build_object('expected_version','2','prepayment_fee_months','0'));
  raise exception 'EXPECTED_FEE_PAIR_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
 begin
  perform public.save_loan_conditions(input||jsonb_build_object('expected_version','2','rate_changes',
   jsonb_build_array(jsonb_build_object('effective_on','2024-03-01','annual_rate','4'))));
  raise exception 'EXPECTED_EARLY_CHANGE_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'LOAN_RATE_CHANGE_INVALID' then raise; end if; end;
 begin
  perform public.save_loan_conditions(input||jsonb_build_object('expected_version','2','rate_changes',
   jsonb_build_array(jsonb_build_object('effective_on','2025-03-01','annual_rate','4'),jsonb_build_object('effective_on','2025-03-01','annual_rate','5'))));
  raise exception 'EXPECTED_DUPLICATE_DAY_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'LOAN_RATE_CHANGE_INVALID' then raise; end if; end;

 ws:=public.asset_workspace();
 row:=ws->'loans'->0;
 if (row->>'grace_months')::int<>6 or row->>'prepayment_fee_rate'<>'1.2000' or (row->>'prepayment_fee_months')::int<>36
  or jsonb_array_length(row->'rate_changes')<>2 or (row->>'conditions_version')::int<>2 then raise exception 'WORKSPACE_CONDITIONS %',row; end if;
 if (select count(*) from public.audit_logs where entity_type='loan' and entity_id=loan and action='conditions')<>2 then
  raise exception 'CONDITIONS_AUDIT'; end if;
 begin
  update public.loan_conditions set grace_months=0;
  if found then raise exception 'EXPECTED_READ_ONLY'; end if;
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','41414141-0000-4000-8000-000000000002',true);
 begin
  perform public.save_loan_conditions(input||jsonb_build_object('expected_version','0'));
  raise exception 'EXPECTED_FOREIGN_LOAN_REJECTED';
 exception when no_data_found then if sqlerrm<>'LOAN_NOT_FOUND' then raise; end if; end;
end $$;
set constraints all immediate;
rollback;
