begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','31313131-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('정산 통장','asset');
 card uuid:=public.create_krw_payment_account('정산 카드','liability');
 sid uuid:=gen_random_uuid(); movement uuid; bill jsonb; manual jsonb; workspace jsonb;
 category uuid:=public.create_krw_expense_category('검증 소비');
 draft uuid; purchase uuid; refund uuid; sources jsonb;
begin
 bill:=jsonb_build_object('id',sid,'card_id',card,'bank_id',bank,'month','2024-11','start','2024-10-01','end','2024-10-31','due','2024-11-15','billed','3000','source','카드사','stage','review','revision',0,'items','[]'::jsonb);
 perform public.save_statement_review(bill);
 if public.statement_workspace('2024-11-01',true)->'history'<>'[]'::jsonb then raise exception 'DRAFT_IN_HISTORY';end if;
 perform public.save_statement_review(bill||'{"stage":"confirmed","revision":1}');
 manual:=jsonb_build_object('id',sid,'request',gen_random_uuid(),'bank',bank,'amount','2000','at','2024-11-15T12:00:00+09:00','method','선결제','evidence','출금 확인');
 perform public.statement_manual_payment(manual);
 perform public.statement_manual_payment(manual);
 workspace:=public.statement_workspace('2024-11-01');
 if workspace#>>'{rows,0,paid}'<>'2000' or workspace#>>'{rows,0,billed}'<>'3000' or jsonb_array_length(workspace->'payments')<>1 then raise exception 'PAYMENT_REPLAY';end if;
 if (public.summarize_confirmed_purchases('2024-11-01')->>'spending_minor')::numeric<>0 then raise exception 'DUPLICATE_SPENDING';end if;
 begin
 perform public.statement_manual_payment(manual||jsonb_build_object('request',gen_random_uuid(),'amount','1500'));
 raise exception 'FAILED_TO_ROLL_BACK';
 exception when invalid_parameter_value then null; end;
 if (select count(*) from public.account_movements)<>1 then raise exception 'PARTIAL_WRITE';end if;
 movement:=(workspace#>>'{payments,0,id}')::uuid;
 perform public.allocate_card_statement_payment(sid,movement,'0');
 if (public.statement_workspace('2024-11-01')#>>'{rows,0,paid}')<>'0' or (select count(*) from public.account_movements)<>1 then raise exception 'UNLINK_DELETED_MOVEMENT';end if;
 draft:=public.create_pending_expense('분할 원구매',10001,'2024-10-03T00:00:00Z','credit_card',card,category);
 purchase:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 perform public.save_card_installment_plan(purchase,0,'2024-11-01',3,'10001','100');
 sources:=public.statement_sources(card,'2024-10-01','2024-10-31','2024-11-01');
 if sources#>>'{0,tx}' is distinct from purchase::text or sources#>>'{0,outstanding}' is distinct from '6667'
 or public.statement_workspace('2024-11-01',true)->>'future' is distinct from '6667'
 then raise exception 'INSTALLMENT_FORECAST_MISMATCH';end if;
 refund:=(public.post_account_movement('purchase_refund','100','2024-12-03T00:00:00Z',gen_random_uuid(),null,null,purchase)->>'transaction_id')::uuid;
 select x into sources from jsonb_array_elements(public.statement_sources(card,'2024-12-01','2024-12-31','2024-12-01')) x where x->>'tx'=refund::text;
 if sources->>'originalTx' is distinct from purchase::text or sources->>'amount' is distinct from '-100' or sources->>'original' is distinct from '10001'
 then raise exception 'FOLLOWING_MONTH_REFUND_MISMATCH';end if;
 perform set_config('request.jwt.claim.sub','31313131-0000-4000-8000-000000000002',true);
 if jsonb_array_length(public.statement_workspace('2024-11-01')->'rows')<>0 then raise exception 'USER_ISOLATION';end if;
end $$;
set constraints all immediate;
rollback;
