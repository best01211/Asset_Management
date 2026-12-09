begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','46464646-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid := public.create_krw_payment_account('Budget installment bank','asset');
 card uuid := public.create_krw_payment_account('Budget installment card','liability');
 category uuid := public.create_krw_expense_category('Budget installment goods');
 draft uuid;
 purchase uuid;
 other uuid;
 budget jsonb;
begin
 perform public.record_account_opening_balance(bank,'500000','2024-01-01T00:00:00+09:00');
 perform public.record_account_opening_balance(card,'0','2024-01-01T00:00:00+09:00');
 draft := public.create_pending_expense('Goods in three bills',10001,'2024-02-10T12:00:00+09:00','credit_card',card,category);
 purchase := (public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 draft := public.create_pending_expense('Lunch',2000,'2024-02-11T12:00:00+09:00','credit_card',card,category);
 other := (public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;

 -- Without a plan the whole purchase counts in its month.
 if public.get_monthly_budget('2024-02-01')->>'spent_minor' is distinct from '12001'
 then raise exception 'UNPLANNED_PURCHASE_NOT_COUNTED %',public.get_monthly_budget('2024-02-01'); end if;

 -- Billed from the next month: February keeps only the lunch, each bill month adds principal and fee.
 perform public.save_card_installment_plan(purchase,0,'2024-03-01',3,'10001','100');
 budget := public.get_monthly_budget('2024-02-01');
 if budget->>'spent_minor' is distinct from '2000'
  or (select item->>'spent_minor' from jsonb_array_elements(budget->'categories') item where item->>'category_id'=category::text) is distinct from '2000'
  or public.get_monthly_budget('2024-03-01')->>'spent_minor' is distinct from '3368'
  or (select item->>'spent_minor' from jsonb_array_elements(public.get_monthly_budget('2024-03-01')->'categories') item
      where item->>'category_id'=category::text) is distinct from '3368'
  or public.get_monthly_budget('2024-04-01')->>'spent_minor' is distinct from '3367'
  or public.get_monthly_budget('2024-05-01')->>'spent_minor' is distinct from '3366'
  or public.get_monthly_budget('2024-06-01')->>'spent_minor' is distinct from '0'
 then raise exception 'INSTALLMENT_BILLS_NOT_BUDGETED %',budget; end if;
 -- The ledger summary still records the purchase in full.
 if public.summarize_confirmed_purchases('2024-02-01')->>'spending_minor' is distinct from '12001'
 then raise exception 'LEDGER_SUMMARY_CHANGED'; end if;

 -- Billed from the purchase month: February holds the first bill instead of the purchase.
 perform public.save_card_installment_plan(purchase,1,'2024-02-01',3,'10001','0');
 if public.get_monthly_budget('2024-02-01')->>'spent_minor' is distinct from '5334'
 then raise exception 'SAME_MONTH_BILL_INVALID %',public.get_monthly_budget('2024-02-01'); end if;

 -- A refund after saving needs review, so the purchase counts in full again until the plan is saved.
 perform public.post_account_movement('purchase_refund','1001','2024-03-03T09:00:00+09:00',gen_random_uuid(),null,null,purchase);
 if public.get_monthly_budget('2024-02-01')->>'spent_minor' is distinct from '12001'
  or public.get_monthly_budget('2024-03-01')->>'spent_minor' is distinct from '-1001'
 then raise exception 'REVIEW_PLAN_SHIFTED %',public.get_monthly_budget('2024-03-01'); end if;
end;
$$;
set constraints all immediate;
rollback;
