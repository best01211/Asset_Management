begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','40404040-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('배당 테스트 통장','asset');
 dividend uuid; interest uuid; plan jsonb; ws jsonb; item jsonb;
begin
 perform public.initialize_category_catalog();
 select id into dividend from public.categories where system_key='investment/2';
 select id into interest from public.categories where system_key='investment/1';
 perform public.record_account_opening_balance(bank,'100000','2024-01-01T00:00:00Z');

 -- 배당금 is kept for the investment screen: no receipt, no recurring income, no switching a plan to it.
 begin
  perform public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',dividend,'account_id',bank,
   'amount_minor','50000','received_at','2024-02-25T01:00:00Z'));
  raise exception 'EXPECTED_DIVIDEND_RECEIPT_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INCOME_CATEGORY_DIVIDEND' then raise; end if; end;
 if exists (select 1 from public.transactions where kind='income') then raise exception 'DIVIDEND_LEDGER_LEFT'; end if;
 begin
  perform public.save_recurring_income(jsonb_build_object('request_id',gen_random_uuid(),'name','배당','category_id',dividend,'account_id',bank,
   'amount_minor','50000','day_of_month',15,'starts_on','2024-03-01'));
  raise exception 'EXPECTED_DIVIDEND_PLAN_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INCOME_CATEGORY_DIVIDEND' then raise; end if; end;
 plan:=public.save_recurring_income(jsonb_build_object('request_id',gen_random_uuid(),'name','예금 이자','category_id',interest,'account_id',bank,
  'amount_minor','5000','day_of_month',15,'starts_on','2024-03-01'));
 begin
  perform public.save_recurring_income(jsonb_build_object('id',plan->>'id','expected_version','1','name','예금 이자','category_id',dividend,
   'account_id',bank,'amount_minor','5000','day_of_month',15));
  raise exception 'EXPECTED_DIVIDEND_SWITCH_REJECTED';
 exception when invalid_parameter_value then if sqlerrm<>'INCOME_CATEGORY_DIVIDEND' then raise; end if; end;

 -- Bank interest still records as income.
 perform public.record_income(jsonb_build_object('request_id',gen_random_uuid(),'category_id',interest,'account_id',bank,
  'amount_minor','5000','received_at','2024-03-15T01:00:00Z'));

 ws:=public.income_workspace('2024-03-01');
 select c into item from jsonb_array_elements(ws->'categories') c where c->>'id'=dividend::text;
 if not (item->>'investment_only')::boolean then raise exception 'DIVIDEND_FLAG %',item; end if;
 select c into item from jsonb_array_elements(ws->'categories') c where c->>'id'=interest::text;
 if (item->>'investment_only')::boolean then raise exception 'INTEREST_FLAG %',item; end if;
 if jsonb_array_length(ws->'records')<>1 then raise exception 'WORKSPACE_RECORDS %',ws->'records'; end if;
end $$;
set constraints all immediate;
rollback;
