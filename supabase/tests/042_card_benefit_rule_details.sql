begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','42424242-0000-4000-8000-000000000001',true);
do $$
declare
 card uuid:=public.save_payment_card(jsonb_build_object('name','세부 카드','kind','credit'));
 bank uuid:=public.create_krw_payment_account('세부 통장','asset');
 food uuid:=public.create_krw_expense_category('세부 식비');
 terms jsonb; ws jsonb; rule jsonb; draft uuid; purchase uuid; debit uuid; line jsonb;
begin
 terms:=jsonb_build_object('card_id',card,'request_id',gen_random_uuid(),'effective_from','2024-01-01','source','세부 약관',
  'tiers',jsonb_build_array(jsonb_build_object('min_prior','300000','cap',null),jsonb_build_object('min_prior','700000','cap',null)),
  'rules',jsonb_build_array(
   jsonb_build_object('label','커피 정액','category_ids',jsonb_build_array(food),'rate_bps',0,'flat','1000','min_purchase','5000','cap',null,
    'tier_caps',jsonb_build_array('3000','6000'),'exclude_installment',true,'exclude_overseas',true),
   jsonb_build_object('label','기본','category_ids','[]'::jsonb,'rate_bps',100,'min_purchase','0','cap',null)));
 perform public.save_card_benefit_terms(terms);
 ws:=public.card_benefit_workspace('2024-02-01');
 rule:=ws#>'{terms,0,rules,0}';
 if rule->>'flat'<>'1000' or (rule->>'rate_bps')::int<>0 or rule->'tier_caps'<>'["3000","6000"]'::jsonb
  or not (rule->>'exclude_installment')::boolean or not (rule->>'exclude_overseas')::boolean then raise exception 'RULE_READ %',rule; end if;
 rule:=ws#>'{terms,0,rules,1}';
 if rule->'flat'<>'null'::jsonb or rule->'tier_caps'<>'null'::jsonb or (rule->>'exclude_installment')::boolean then
  raise exception 'DEFAULT_RULE_READ %',rule; end if;

 -- Invalid rule shapes.
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',jsonb_build_array(
   jsonb_build_object('label','둘 다','category_ids','[]'::jsonb,'rate_bps',100,'flat','500','min_purchase','0','cap',null))));
  raise exception 'EXPECTED_RATE_AND_FLAT_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',jsonb_build_array(
   jsonb_build_object('label','없음','category_ids','[]'::jsonb,'rate_bps',0,'min_purchase','0','cap',null))));
  raise exception 'EXPECTED_EMPTY_RULE_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',jsonb_build_array(
   jsonb_build_object('label','구간','category_ids','[]'::jsonb,'rate_bps',100,'min_purchase','0','cap',null,'tier_caps',jsonb_build_array('1')))));
  raise exception 'EXPECTED_TIER_CAPS_LENGTH_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.estimate_card_benefit(card,'2024-02-01',food,'10000','300000','0');
  raise exception 'EXPECTED_LEGACY_ESTIMATE_REFUSED';
 exception when invalid_parameter_value then if sqlerrm<>'BENEFIT_TERMS_REQUIRE_WORKSPACE' then raise; end if; end;

 -- Overseas marks and installment flags reach the workspace lines.
 draft:=public.create_pending_expense('해외 카페',8000,'2024-02-03T03:00:00Z','credit_card',card,food);
 purchase:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 draft:=public.create_pending_expense('통장 카페',8000,'2024-02-03T04:00:00Z','debit_card',bank,food);
 debit:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 if not public.set_card_purchase_overseas(purchase,true) or not public.set_card_purchase_overseas(purchase,true) then
  raise exception 'MARK_OVERSEAS'; end if;
 begin
  perform public.set_card_purchase_overseas(debit,true);
  raise exception 'EXPECTED_DEBIT_REJECTED';
 exception when no_data_found then if sqlerrm<>'CARD_PURCHASE_NOT_FOUND' then raise; end if; end;
 perform public.save_card_installment_plan(purchase,0,'2024-03-01',3,'8000','0');
 line:=public.card_benefit_workspace('2024-02-01')#>'{lines,0}';
 if not (line->>'overseas')::boolean or not (line->>'installment')::boolean then raise exception 'LINE_FLAGS %',line; end if;
 perform public.set_card_purchase_overseas(purchase,false);
 line:=public.card_benefit_workspace('2024-02-01')#>'{lines,0}';
 if (line->>'overseas')::boolean then raise exception 'UNMARK_OVERSEAS %',line; end if;
 if (select count(*) from public.audit_logs where entity_type='card_purchase' and entity_id=purchase)<>2 then raise exception 'OVERSEAS_AUDIT'; end if;
 begin
  delete from public.card_overseas_purchases;
  if found then raise exception 'EXPECTED_READ_ONLY'; end if;
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','42424242-0000-4000-8000-000000000002',true);
 begin
  perform public.set_card_purchase_overseas(purchase,true);
  raise exception 'EXPECTED_FOREIGN_PURCHASE_REJECTED';
 exception when no_data_found then null; end;
end $$;
set constraints all immediate;
rollback;
