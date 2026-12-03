begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','35353535-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('대출 통장','asset');
 card uuid:=public.create_krw_payment_account('대출 테스트 카드','liability');
 interest uuid:=public.create_krw_expense_category('대출 이자');
 request uuid:=gen_random_uuid();
 input jsonb; created jsonb; loan uuid; account uuid; paid jsonb; again jsonb; ws jsonb; summary jsonb; daily jsonb;
begin
 perform public.record_account_opening_balance(bank,'5000000','2024-01-01T00:00:00Z');
 input:=jsonb_build_object('request_id',request,'name','전세자금대출','lender','테스트 은행','original_principal_minor','12000000',
  'balance_minor','10000000','balance_at','2024-02-01T00:00:00Z','annual_rate','4.5','method','equal_payment',
  'start_date','2023-08-01','term_months',24,'payment_day',25,'repayment_account_id',bank,'interest_category_id',interest);
 created:=public.register_loan(input);
 loan:=(created->>'loan_id')::uuid; account:=(created->>'account_id')::uuid;
 if (created->>'replayed')::boolean or not (public.register_loan(input)->>'replayed')::boolean then raise exception 'LOAN_NOT_IDEMPOTENT'; end if;
 begin
  perform public.register_loan(input||'{"annual_rate":"5"}');
  raise exception 'EXPECTED_LOAN_CONFLICT';
 exception when unique_violation then if sqlerrm<>'LOAN_REQUEST_CONFLICT' then raise; end if; end;
 begin
  perform public.register_loan(input||jsonb_build_object('request_id',gen_random_uuid()));
  raise exception 'EXPECTED_NAME_TAKEN';
 exception when unique_violation then if sqlerrm<>'LOAN_NAME_TAKEN' then raise; end if; end;
 begin
  perform public.register_loan(input||jsonb_build_object('request_id',gen_random_uuid(),'name','다른 대출','balance_minor','13000000'));
  raise exception 'EXPECTED_BALANCE_OVER_PRINCIPAL';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.register_loan(input||jsonb_build_object('request_id',gen_random_uuid(),'name','카드 상환 대출','repayment_account_id',card));
  raise exception 'EXPECTED_CARD_REPAYMENT_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'REPAYMENT_ACCOUNT_INVALID' then raise; end if; end;

 -- Loan accounts are liabilities but never payment or card choices.
 if (select active from public.financial_accounts where id=account) then raise exception 'LOAN_ACCOUNT_ACTIVE'; end if;
 if exists (select 1 from jsonb_array_elements(public.statement_workspace('2024-02-01')->'accounts') a where a->>'id'=account::text)
 then raise exception 'LOAN_LISTED_AS_CARD'; end if;

 paid:=public.record_loan_payment(jsonb_build_object('request_id',request,'loan_id',loan,'paid_at','2024-02-25T01:00:00Z',
  'installment',7,'principal_minor','400000','interest_minor','37500'));
 again:=public.record_loan_payment(jsonb_build_object('request_id',request,'loan_id',loan,'paid_at','2024-02-25T01:00:00Z',
  'installment',7,'principal_minor','400000','interest_minor','37500'));
 if not (again->>'replayed')::boolean or again->>'payment_id'<>paid->>'payment_id' then raise exception 'PAYMENT_NOT_IDEMPOTENT'; end if;
 begin
  perform public.record_loan_payment(jsonb_build_object('request_id',request,'loan_id',loan,'paid_at','2024-02-25T01:00:00Z',
   'installment',7,'principal_minor','400001','interest_minor','37500'));
  raise exception 'EXPECTED_PAYMENT_CONFLICT';
 exception when unique_violation then if sqlerrm<>'LOAN_REQUEST_CONFLICT' then raise; end if; end;
 begin
  perform public.record_loan_payment(jsonb_build_object('request_id',gen_random_uuid(),'loan_id',loan,'paid_at','2024-03-25T01:00:00Z',
   'principal_minor','9600001','interest_minor','0'));
  raise exception 'EXPECTED_PRINCIPAL_LIMIT';
 exception when invalid_parameter_value then if sqlerrm<>'LOAN_PRINCIPAL_EXCEEDS_BALANCE' then raise; end if; end;
 begin
  perform public.record_loan_payment(jsonb_build_object('request_id',gen_random_uuid(),'loan_id',loan,'paid_at','2024-01-25T01:00:00Z',
   'principal_minor','1','interest_minor','0'));
  raise exception 'EXPECTED_BEFORE_BALANCE';
 exception when invalid_parameter_value then if sqlerrm<>'LOAN_PAYMENT_BEFORE_BALANCE' then raise; end if; end;
 -- Interest only (e.g. grace period) posts one entry.
 perform public.record_loan_payment(jsonb_build_object('request_id',gen_random_uuid(),'loan_id',loan,'paid_at','2024-03-25T01:00:00Z',
  'principal_minor','0','interest_minor','36000'));

 if (select balance from public.calculate_account_balance(account,statement_timestamp()))<>9600000 then raise exception 'LOAN_BALANCE'; end if;
 if (select balance from public.calculate_account_balance(bank,statement_timestamp()))<>5000000-400000-37500-36000 then raise exception 'BANK_BALANCE'; end if;
 if (select count(*) from public.transactions where kind in ('loan_repayment','loan_interest'))<>3 then raise exception 'LOAN_POSTINGS'; end if;
 if (select count(*) from public.audit_logs where entity_type='loan')<>3 then raise exception 'LOAN_AUDIT'; end if;

 -- Interest is spending in its category; principal is not.
 summary:=public.summarize_confirmed_purchases('2024-02-01');
 if summary->>'spending_minor'<>'37500' or summary->>'fee_minor'<>'37500'
  or summary#>>'{categories,0,id}'<>interest::text or summary#>>'{categories,0,amount_minor}'<>'37500'
 then raise exception 'SUMMARY_MISMATCH %',summary; end if;
 daily:=public.read_budget_workspace('2024-03-01')->'daily';
 if (select sum((d->>'amount_minor')::bigint) from jsonb_array_elements(daily) d where d->>'category_id'=interest::text and d->>'day' like '2024-03-%')<>36000
 then raise exception 'BUDGET_MISMATCH %',daily; end if;
 if public.calculate_monthly_closing_snapshot('2024-02-01')#>>array['category_counts',interest::text]<>'1'
 then raise exception 'CLOSING_CATEGORY_MISMATCH'; end if;

 ws:=public.asset_workspace();
 if jsonb_array_length(ws->'loans')<>1 or ws#>>'{loans,0,balance_minor}'<>'9600000' or ws#>>'{loans,0,opening_minor}'<>'10000000'
  or ws#>>'{loans,0,annual_rate}'<>'4.5000' or ws#>>'{loans,0,method}'<>'equal_payment'
 then raise exception 'WORKSPACE_LOANS %',ws->'loans'; end if;
 if jsonb_array_length(ws->'payments')<>2 or ws#>>'{payments,0,installment}'<>'7' then raise exception 'WORKSPACE_PAYMENTS'; end if;
 if not exists (select 1 from jsonb_array_elements(ws->'accounts') a where a->>'id'=account::text and (a->>'loan')::boolean and a->>'balance_minor'='9600000')
 then raise exception 'WORKSPACE_ACCOUNTS %',ws->'accounts'; end if;
 if not exists (select 1 from jsonb_array_elements(ws->'categories') c where c->>'id'=interest::text) then raise exception 'WORKSPACE_CATEGORIES'; end if;

 begin
  update public.loans set annual_rate=1;
  raise exception 'EXPECTED_LOAN_IMMUTABLE';
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','35353535-0000-4000-8000-000000000002',true);
 ws:=public.asset_workspace();
 if jsonb_array_length(ws->'loans')<>0 or jsonb_array_length(ws->'payments')<>0 then raise exception 'USER_ISOLATION'; end if;
 begin
  perform public.record_loan_payment(jsonb_build_object('request_id',gen_random_uuid(),'loan_id',loan,'paid_at','2024-03-25T01:00:00Z',
   'principal_minor','1','interest_minor','0'));
  raise exception 'EXPECTED_FOREIGN_LOAN_REJECTED';
 exception when no_data_found then if sqlerrm<>'LOAN_NOT_FOUND' then raise; end if; end;
end $$;
set constraints all immediate;
rollback;
