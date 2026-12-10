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

 -- Billed from the next month: each bill (principal and fee) counts the month before it is billed, so February
 -- holds the lunch and bill 1 instead of the purchase, and May, the last bill month, holds nothing.
 perform public.save_card_installment_plan(purchase,0,'2024-03-01',3,'10001','100');
 budget := public.get_monthly_budget('2024-02-01');
 if budget->>'spent_minor' is distinct from '5368'
  or (select item->>'spent_minor' from jsonb_array_elements(budget->'categories') item where item->>'category_id'=category::text) is distinct from '5368'
  or public.get_monthly_budget('2024-03-01')->>'spent_minor' is distinct from '3367'
  or (select item->>'spent_minor' from jsonb_array_elements(public.get_monthly_budget('2024-03-01')->'categories') item
      where item->>'category_id'=category::text) is distinct from '3367'
  or public.get_monthly_budget('2024-04-01')->>'spent_minor' is distinct from '3366'
  or public.get_monthly_budget('2024-05-01')->>'spent_minor' is distinct from '0'
  or public.get_monthly_budget('2024-01-01')->>'spent_minor' is distinct from '0'
 then raise exception 'INSTALLMENT_BILLS_NOT_BUDGETED %',budget; end if;
 -- The ledger summary still records the purchase in full.
 if public.summarize_confirmed_purchases('2024-02-01')->>'spending_minor' is distinct from '12001'
 then raise exception 'LEDGER_SUMMARY_CHANGED'; end if;

 -- Billed from the purchase month: no bill counts before the purchase, so bill 1 (billed in February) and bill 2
 -- (spent in February) both land in February, bill 3 in March, and January stays empty.
 perform public.save_card_installment_plan(purchase,1,'2024-02-01',3,'10001','0');
 if public.get_monthly_budget('2024-02-01')->>'spent_minor' is distinct from '8668'
  or public.get_monthly_budget('2024-03-01')->>'spent_minor' is distinct from '3333'
  or public.get_monthly_budget('2024-04-01')->>'spent_minor' is distinct from '0'
  or public.get_monthly_budget('2024-01-01')->>'spent_minor' is distinct from '0'
 then raise exception 'SAME_MONTH_BILL_INVALID %',public.get_monthly_budget('2024-02-01'); end if;

 -- A refund after saving needs review, so the purchase counts in full again until the plan is saved.
 perform public.post_account_movement('purchase_refund','1001','2024-03-03T09:00:00+09:00',gen_random_uuid(),null,null,purchase);
 if public.get_monthly_budget('2024-02-01')->>'spent_minor' is distinct from '12001'
  or public.get_monthly_budget('2024-03-01')->>'spent_minor' is distinct from '-1001'
 then raise exception 'REVIEW_PLAN_SHIFTED %',public.get_monthly_budget('2024-03-01'); end if;

 -- 300,000 won bought on 5 December in three bills from January: 100,000 each in December, January and February,
 -- and nothing in March although its bill arrives then.
 draft := public.create_pending_expense('December goods',300000,'2024-12-05T12:00:00+09:00','credit_card',card,category);
 purchase := (public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 perform public.save_card_installment_plan(purchase,0,'2025-01-01',3,'300000','0');
 if public.get_monthly_budget('2024-12-01')->>'spent_minor' is distinct from '100000'
  or public.get_monthly_budget('2025-01-01')->>'spent_minor' is distinct from '100000'
  or public.get_monthly_budget('2025-02-01')->>'spent_minor' is distinct from '100000'
  or public.get_monthly_budget('2025-03-01')->>'spent_minor' is distinct from '0'
  or public.get_monthly_budget('2024-11-01')->>'spent_minor' is distinct from '0'
 then raise exception 'SPENT_MONTH_EXAMPLE_INVALID %',public.get_monthly_budget('2024-12-01'); end if;

 -- First billed two months after the purchase: the purchase month drops the principal and each bill still counts
 -- one month before it is billed (July, August, September).
 draft := public.create_pending_expense('June goods',90000,'2024-06-10T12:00:00+09:00','credit_card',card,category);
 purchase := (public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 perform public.save_card_installment_plan(purchase,0,'2024-08-01',3,'90000','0');
 if public.get_monthly_budget('2024-06-01')->>'spent_minor' is distinct from '0'
  or public.get_monthly_budget('2024-07-01')->>'spent_minor' is distinct from '30000'
  or public.get_monthly_budget('2024-08-01')->>'spent_minor' is distinct from '30000'
  or public.get_monthly_budget('2024-09-01')->>'spent_minor' is distinct from '30000'
  or public.get_monthly_budget('2024-10-01')->>'spent_minor' is distinct from '0'
 then raise exception 'LATE_FIRST_BILL_INVALID %',public.get_monthly_budget('2024-06-01'); end if;
end;
$$;
set constraints all immediate;
rollback;
