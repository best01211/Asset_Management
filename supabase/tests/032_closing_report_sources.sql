begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','32323232-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('보고서 통장','asset');
 card uuid:=public.create_krw_payment_account('보고서 카드','liability');
 category uuid:=public.create_krw_expense_category('보고서 지출');
 bill uuid; draft uuid; purchase uuid; payment uuid; snapshot jsonb;
begin
 draft:=public.create_pending_expense('구매',3000,'2024-05-01T10:00:00+09:00','credit_card',card,category);
 purchase:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 bill:=public.register_card_statement(card,'2024-05-01','2024-05-25','3000',null,'명세서');
 perform public.save_monthly_financial_closing('2024-05-01',0);
 perform public.post_account_movement('purchase_refund','500','2024-05-20T00:00:00+09:00',gen_random_uuid(),null,null,purchase);
 payment:=(public.post_account_movement('card_payment','2000','2024-05-25T00:00:00+09:00',gen_random_uuid(),bank,card)->>'transaction_id')::uuid;
 perform public.allocate_card_statement_payment(bill,payment,'2000');
 snapshot:=public.get_monthly_financial_closing('2024-05-01',1);
 if snapshot#>>'{saved,snapshot,ledger,spending_minor}' is distinct from '3000'
 or snapshot#>>'{current,ledger,spending_minor}' is distinct from '2500'
 or snapshot#>>'{saved,snapshot,statements,0,paid_minor}' is distinct from '0'
 or snapshot#>>'{current,statements,0,remaining_minor}' is distinct from '1000'
 then raise exception 'REPORT_VERSION_MISMATCH';end if;
end $$;
rollback;
