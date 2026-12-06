begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','43434343-0000-4000-8000-000000000001',true);
do $$
declare ws jsonb; card jsonb; stored jsonb;
begin
 if public.save_card_catalog(jsonb_build_array(
   jsonb_build_object('card_id',2885,'name','생활 카드','issuer','A카드','kind','credit','summary','생활 5% 할인',
    'annual_fee','20000','available',true,'lastmod','2026-06-15T17:31:44+09:00','extracted',true,
    'benefits',jsonb_build_array(jsonb_build_object('category','생활','rate_bps',500,'label','생활 5% 할인'))),
   jsonb_build_object('card_id',1,'name','단종 카드','kind','check','available',false,'annual_fee',null)),true)<>2 then
  raise exception 'CATALOG_SAVE'; end if;
 -- Upsert replaces a card.
 perform public.save_card_catalog(jsonb_build_array(jsonb_build_object('card_id',1,'name','단종 카드 2','kind','check','available',false)));
 ws:=public.card_report_workspace();
 if jsonb_array_length(ws->'catalog')<>2 or ws->>'refreshed_at' is null then raise exception 'WORKSPACE %',ws; end if;
 card:=ws#>'{catalog,1}';
 if card->>'name'<>'생활 카드' or card->>'annual_fee'<>'20000' or (card#>>'{benefits,0,rate_bps}')::int<>500 then
  raise exception 'CARD %',card; end if;
 if ws#>>'{catalog,0,name}'<>'단종 카드 2' then raise exception 'UPSERT'; end if;

 begin
  perform public.save_card_catalog(jsonb_build_array(jsonb_build_object('card_id',2,'name','x','kind','credit','available',true,
   'benefits',jsonb_build_array(jsonb_build_object('category','생활','rate_bps',0,'label','x')))));
  raise exception 'EXPECTED_ZERO_RATE_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_card_catalog(jsonb_build_array(jsonb_build_object('card_id',2,'name','x','kind','bank','available',true)));
  raise exception 'EXPECTED_KIND_REJECTED';
 exception when invalid_parameter_value then null; end;

 if not public.save_card_benefit_candidate(2885,jsonb_build_object('tiers','[]'::jsonb,'rules','[]'::jsonb)) then raise exception 'CANDIDATE'; end if;
 begin
  perform public.save_card_benefit_candidate(9,jsonb_build_object('tiers','[]'::jsonb,'rules','[]'::jsonb));
  raise exception 'EXPECTED_UNKNOWN_CARD';
 exception when no_data_found then if sqlerrm<>'CATALOG_CARD_NOT_FOUND' then raise; end if; end;
 if jsonb_array_length(public.card_report_workspace()->'candidates')<>1 then raise exception 'CANDIDATE_LIST'; end if;
 perform public.save_card_benefit_candidate(2885,null);
 if jsonb_array_length(public.card_report_workspace()->'candidates')<>0 then raise exception 'CANDIDATE_REMOVE'; end if;

 -- A report is written once.
 stored:=public.save_card_benefit_report('2026-11-01',jsonb_build_object('total','12430'));
 stored:=public.save_card_benefit_report('2026-11-01',jsonb_build_object('total','99999'));
 if stored->>'total'<>'12430' then raise exception 'REPORT_IMMUTABLE %',stored; end if;
 begin
  perform public.save_card_benefit_report('2026-11-02',jsonb_build_object('total','1'));
  raise exception 'EXPECTED_DAY_REJECTED';
 exception when invalid_parameter_value then null; end;
 begin
  update public.card_benefit_reports set report='{}';
  if found then raise exception 'EXPECTED_READ_ONLY'; end if;
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub','43434343-0000-4000-8000-000000000002',true);
 ws:=public.card_report_workspace();
 if jsonb_array_length(ws->'catalog')<>0 or jsonb_array_length(ws->'reports')<>0 then raise exception 'ISOLATION %',ws; end if;
end $$;
rollback;
