begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','53535353-0000-4000-8000-000000000001',true);
do $$
declare
 card uuid := public.create_krw_payment_account('Bill report card','liability');
 category uuid := public.create_krw_expense_category('Bill report goods');
 draft uuid;
 purchase uuid;
 budget jsonb;
begin
 perform public.record_account_opening_balance(card,'0','2024-01-01T00:00:00+09:00');
 draft := public.create_pending_expense('Goods in three bills',10001,'2024-02-10T12:00:00+09:00','credit_card',card,category);
 purchase := (public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 draft := public.create_pending_expense('Lunch',2000,'2024-02-11T12:00:00+09:00','credit_card',card,category);
 perform public.approve_pending_expense(draft,1,gen_random_uuid());

 -- Without a plan nothing is an installment bill.
 if public.get_monthly_budget('2024-02-01')->>'installment_minor' is distinct from '0'
 then raise exception 'UNPLANNED_BILLS_REPORTED %',public.get_monthly_budget('2024-02-01'); end if;

 -- Billed from March: February counts bill 1 (3,334 principal + 34 fee) beside the 2,000 lunch, and the bills are
 -- reported on their own while spent_minor stays as before.
 perform public.save_card_installment_plan(purchase,0,'2024-03-01',3,'10001','100');
 budget := public.get_monthly_budget('2024-02-01');
 if budget->>'spent_minor' is distinct from '5368' or budget->>'installment_minor' is distinct from '3368'
  or public.get_monthly_budget('2024-03-01')->>'installment_minor' is distinct from '3367'
  or public.get_monthly_budget('2024-04-01')->>'installment_minor' is distinct from '3366'
  or public.get_monthly_budget('2024-05-01')->>'installment_minor' is distinct from '0'
 then raise exception 'BILLS_NOT_REPORTED %',budget; end if;

 -- Billed from February: bills 1 and 2 both count in February.
 perform public.save_card_installment_plan(purchase,1,'2024-02-01',3,'10001','0');
 budget := public.get_monthly_budget('2024-02-01');
 if budget->>'spent_minor' is distinct from '8668' or budget->>'installment_minor' is distinct from '6668'
  or public.get_monthly_budget('2024-03-01')->>'installment_minor' is distinct from '3333'
 then raise exception 'SAME_MONTH_BILLS_NOT_REPORTED %',budget; end if;

 -- The budget workspace carries the field too.
 if public.read_budget_workspace('2024-02-01')->>'installment_minor' is distinct from '6668'
 then raise exception 'WORKSPACE_BILLS_MISSING'; end if;
end;
$$;
set constraints all immediate;
rollback;
