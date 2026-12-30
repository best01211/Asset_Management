begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','60606060-0000-4000-8000-000000000001',true);
do $$
declare
 card uuid:=public.save_payment_card(jsonb_build_object('name','조건 카드','kind','credit'));
 request uuid:=gen_random_uuid();
 cafe jsonb:=jsonb_build_object('label','카페','category_ids','[]'::jsonb,'rate_bps',0,'flat','1000','min_purchase','10000','cap',null,
  'merchants',jsonb_build_array(' 스타벅스 ','메가MGC커피/메가커피'),'except',jsonb_build_array('상품권'),'per_day',1,'per_month',5,'group','생활');
 coin jsonb:=jsonb_build_object('label','잔돈','category_ids','[]'::jsonb,'rate_bps',0,'unit','1000','min_purchase','20000','cap',null,'per_month',10,'first',true);
 movie jsonb:=jsonb_build_object('label','영화','category_ids','[]'::jsonb,'rate_bps',3500,'max_benefit','7000','min_purchase','10000','cap',null,
  'min_prior','300000','per_year',12);
 abroad jsonb:=jsonb_build_object('label','해외','category_ids','[]'::jsonb,'rate_bps',120,'min_purchase','0','cap',null,
  'min_prior','0','outside_cap',true,'overseas_only',true,'first',false);
 other uuid:=public.save_payment_card(jsonb_build_object('name','단순 카드','kind','credit'));
 plain jsonb; terms jsonb; saved jsonb; bad jsonb; many jsonb;
begin
 terms:=jsonb_build_object('card_id',card,'request_id',request,'effective_from','2024-01-01','source','공식 안내',
  'tiers',jsonb_build_array(jsonb_build_object('min_prior','200000','cap','5000')),
  'rules',jsonb_build_array(cafe,coin,movie,abroad),'notes',jsonb_build_array('간편결제 1%는 결제 수단을 알 수 없어 뺌'));
 if public.save_card_benefit_terms(terms)<>1 or public.save_card_benefit_terms(terms)<>1 then raise exception 'SAVE_TWICE'; end if;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('notes','[]'::jsonb));
  raise exception 'EXPECTED_CONFLICT';
 exception when unique_violation then null; end;

 saved:=public.card_benefit_workspace('2024-02-01')#>'{terms,0}';
 if saved->'notes'<>terms->'notes' then raise exception 'NOTES %',saved; end if;
 if saved#>'{rules,0,merchants}'<>'["스타벅스","메가MGC커피/메가커피"]'::jsonb or saved#>'{rules,0,except}'<>'["상품권"]'::jsonb
  or saved#>>'{rules,0,per_day}'<>'1' or saved#>>'{rules,0,per_month}'<>'5' or saved#>>'{rules,0,group}'<>'생활' then raise exception 'CAFE %',saved; end if;
 if saved#>>'{rules,1,unit}'<>'1000' or saved#>'{rules,1,first}'<>'true'::jsonb or saved#>'{rules,1,flat}'<>'null'::jsonb then raise exception 'COIN %',saved; end if;
 if saved#>>'{rules,2,max_benefit}'<>'7000' or saved#>>'{rules,2,min_prior}'<>'300000' or saved#>>'{rules,2,per_year}'<>'12' then raise exception 'MOVIE %',saved; end if;
 if saved#>>'{rules,3,min_prior}'<>'0' or not (saved#>>'{rules,3,outside_cap}')::boolean or not (saved#>>'{rules,3,overseas_only}')::boolean
  or saved#>'{rules,3}' ? 'first' then raise exception 'ABROAD %',saved; end if;

 for bad in select value from jsonb_array_elements(jsonb_build_array(
  coin||'{"rate_bps":100}', coin||'{"flat":"500"}', coin||'{"unit":"1"}', cafe||'{"per_day":0}', cafe||'{"per_month":1000}', cafe||'{"per_year":"5"}',
  cafe||'{"merchants":"스타벅스"}', cafe||'{"merchants":[""]}', cafe||'{"merchants":[1]}', cafe||'{"first":"true"}', movie||'{"max_benefit":"0"}', movie||'{"min_prior":"-1"}')) loop
  begin
   perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',jsonb_build_array(bad)));
   raise exception 'EXPECTED_REJECTED %',bad;
  exception when invalid_parameter_value then null; end;
 end loop;

 -- The older single-rule estimate still answers plain terms and refuses terms with a condition it does not know.
 plain:='{"label":"기본","category_ids":[],"rate_bps":100,"min_purchase":"0","cap":null}';
 perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',jsonb_build_array(plain),'card_id',other));
 if public.estimate_card_benefit(other,'2024-02-01',null,'10000','300000','0')->>'estimated_minor'<>'100' then raise exception 'PLAIN_ESTIMATE'; end if;
 for bad in select value from jsonb_array_elements('[{"merchants":["스타벅스"]},{"except":["상품권"]},{"per_day":1},{"per_month":1},{"per_year":1},
  {"max_benefit":"10"},{"min_prior":"0"},{"outside_cap":true},{"overseas_only":true},{"first":true},{"rate_bps":0,"unit":"1000"}]'::jsonb) loop
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',jsonb_build_array(plain||bad),'card_id',other));
  begin
   perform public.estimate_card_benefit(other,'2024-02-01',null,'10000','300000','0');
   raise exception 'EXPECTED_ESTIMATE_REFUSED %',bad;
  exception when invalid_parameter_value then if sqlerrm<>'BENEFIT_TERMS_REQUIRE_WORKSPACE' then raise; end if; end;
 end loop;

 select jsonb_agg(cafe||jsonb_build_object('label','규칙 '||n)) into many from generate_series(1,20) n;
 if public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',many))<>2 then raise exception 'TWENTY_RULES'; end if;
 begin
  perform public.save_card_benefit_terms(terms||jsonb_build_object('request_id',gen_random_uuid(),'rules',many||jsonb_build_array(coin)));
  raise exception 'EXPECTED_RULE_LIMIT';
 exception when invalid_parameter_value then null; end;
 begin
  perform private.benefit_names('[]',1,1);
  raise exception 'EXPECTED_PRIVATE_HELPER';
 exception when insufficient_privilege then null; end;
end $$;
rollback;
