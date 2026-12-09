begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','34343434-0000-4000-8000-000000000001',true);
do $$
declare
 card uuid:=public.save_payment_card(jsonb_build_object('name','혜택 카드','kind','credit'));
 bank uuid:=public.create_krw_payment_account('혜택 통장','asset');
 food uuid:=public.create_krw_expense_category('혜택 식비');
 tax uuid:=public.create_krw_expense_category('혜택 세금');
 request uuid:=gen_random_uuid();
 terms jsonb; ws jsonb; version integer; draft uuid; purchase uuid; refund uuid; legacy integer;
begin
 terms:=jsonb_build_object('card_id',card,'request_id',request,'effective_from','2024-01-01','effective_until',null,
  'source',' 2024 상품설명서 ','annual_fee','15000','fee_month',3,'excluded',jsonb_build_array(tax),
  'tiers',jsonb_build_array(jsonb_build_object('min_prior','300000','cap','10000'),jsonb_build_object('min_prior','600000','cap','20000')),
  'rules',jsonb_build_array(jsonb_build_object('label','식비','category_ids',jsonb_build_array(food,food),'rate_bps',500,'min_purchase','10000','cap','6000'),
   jsonb_build_object('label','기본','category_ids','[]'::jsonb,'rate_bps',100,'min_purchase','0','cap',null)));
 version:=public.save_card_benefit_terms(terms);
 if version<>1 or public.save_card_benefit_terms(terms)<>1 then raise exception 'TERMS_NOT_IDEMPOTENT'; end if;
 begin
  perform public.save_card_benefit_terms(terms||'{"annual_fee":"20000"}');
  raise exception 'EXPECTED_REQUEST_CONFLICT';
 exception when unique_violation then if sqlerrm<>'CARD_BENEFIT_REQUEST_CONFLICT' then raise; end if; end;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),
   'tiers',jsonb_build_array(jsonb_build_object('min_prior','5','cap',null),jsonb_build_object('min_prior','5','cap',null))));
  raise exception 'EXPECTED_TIER_ORDER_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'card_id',bank));
  raise exception 'EXPECTED_BANK_REJECTED';
 exception when no_data_found then if sqlerrm<>'BENEFIT_CARD_NOT_FOUND' then raise; end if; end;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'excluded',jsonb_build_array(gen_random_uuid())));
  raise exception 'EXPECTED_FOREIGN_CATEGORY_REJECTED';
 exception when no_data_found then if sqlerrm<>'BENEFIT_CATEGORY_NOT_FOUND' then raise; end if; end;
 begin
  perform public.estimate_card_benefit(card,'2024-02-01',food,'10000','300000','0');
  raise exception 'EXPECTED_LEGACY_ESTIMATE_REFUSED';
 exception when invalid_parameter_value then if sqlerrm<>'BENEFIT_TERMS_REQUIRE_WORKSPACE' then raise; end if; end;

 -- Older single-rule registrations still produce workspace rules and tiers.
 legacy:=public.register_card_benefit_terms(card,gen_random_uuid(),'2025-01-01',null,'legacy',food,300,'0',null);
 if legacy<>2 then raise exception 'LEGACY_VERSION'; end if;

 perform public.save_card_benefit_performance(card,'2024-01-01','650000','카드사 앱');
 perform public.save_card_benefit_performance(card,'2024-01-01','640000','카드사 앱 재확인');
 if (select count(*) from public.audit_logs where entity_type='card_benefit_performance')<>2 then raise exception 'PERFORMANCE_AUDIT'; end if;
 begin
  perform public.save_card_benefit_performance(card,'2024-01-02','1','x');
  raise exception 'EXPECTED_MONTH_REJECTED';
 exception when invalid_parameter_value then null; end;

 draft:=public.create_pending_expense('혜택 식당',20000,'2024-02-03T03:00:00Z','credit_card',card,food);
 purchase:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 refund:=(public.post_account_movement('purchase_refund','5000','2024-02-04T03:00:00Z',gen_random_uuid(),null,null,purchase)->>'transaction_id')::uuid;
 draft:=public.create_pending_expense('통장 결제',7000,'2024-02-05T03:00:00Z','debit_card',bank,food);
 perform public.approve_pending_expense(draft,1,gen_random_uuid());

 ws:=public.card_benefit_workspace('2024-02-01');
 if jsonb_array_length(ws->'cards')<>1 or ws#>>'{cards,0,id}'<>card::text then raise exception 'CARDS_MISMATCH'; end if;
 if jsonb_array_length(ws->'terms')<>2 or ws#>>'{terms,0,annual_fee}'<>'15000' or ws#>>'{terms,0,fee_month}'<>'3'
  or jsonb_array_length(ws#>'{terms,0,rules,0,category_ids}')<>1 or ws#>>'{terms,0,source}'<>'2024 상품설명서'
  or ws#>>'{terms,1,rules,0,rate_bps}'<>'300' or ws#>>'{terms,1,tiers,0,min_prior}'<>'0'
 then raise exception 'TERMS_READ_MISMATCH %',ws->'terms'; end if;
 if jsonb_array_length(ws->'lines')<>2 or ws#>>'{lines,0,amount}'<>'20000' or ws#>>'{lines,1,amount}'<>'-5000'
  or ws#>>'{lines,1,original}'<>purchase::text or ws#>>'{lines,1,category_id}'<>food::text
 then raise exception 'CARD_LINES_MISMATCH %',ws->'lines'; end if;
 if (select sum((x->>'amount')::bigint) from jsonb_array_elements(ws->'spending') x where x->>'month'='2024-02')<>22000
 then raise exception 'SPENDING_MISMATCH %',ws->'spending'; end if;
 if ws#>>'{overrides,0,amount}'<>'640000' or ws->>'ledger_start'<>'2024-02-03' then raise exception 'OVERRIDE_OR_START_MISMATCH'; end if;

 perform public.save_card_benefit_performance(card,'2024-01-01',null,null);
 if jsonb_array_length(public.card_benefit_workspace('2024-02-01')->'overrides')<>0 then raise exception 'OVERRIDE_NOT_DELETED'; end if;
 begin
  update public.card_benefit_terms set source='x';
  raise exception 'EXPECTED_TERMS_IMMUTABLE';
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','34343434-0000-4000-8000-000000000002',true);
 ws:=public.card_benefit_workspace('2024-02-01');
 if jsonb_array_length(ws->'terms')<>0 or jsonb_array_length(ws->'lines')<>0 then raise exception 'USER_ISOLATION'; end if;
 begin
  perform public.save_card_benefit_performance(card,'2024-01-01','1','x');
  raise exception 'EXPECTED_FOREIGN_CARD_REJECTED';
 exception when no_data_found then null; end;
end $$;
set constraints all immediate;
rollback;
