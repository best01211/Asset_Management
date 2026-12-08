-- Budgets count a card installment by its bills, not by the purchase: the purchase month drops the planned
-- principal and each billed month adds that bill's principal and fee. The ledger summary keeps the purchase.
-- A plan whose purchase was reversed, or refunded after the plan was saved (needs review), shifts nothing.
create function private.installment_budget_shift(p_month date) returns table(category_id uuid,amount_minor bigint)
language sql stable set search_path='' as $$
 with plans as (
  select p.purchase_id,p.first_month,p.payment_count,p.principal_minor,p.fee_minor,
   date_trunc('month',t.occurred_at at time zone 'Asia/Seoul')::date as purchase_month,
   ((extract(year from p_month)-extract(year from p.first_month))*12
     +extract(month from p_month)-extract(month from p.first_month)+1)::integer as n
  from public.card_installment_plans p
  join public.transactions t on t.user_id=p.user_id and t.id=p.purchase_id and t.currency='KRW'
  where p.user_id=(select auth.uid()) and p.first_month is not null
   and not exists (select 1 from public.purchase_reversals r where r.user_id=p.user_id and r.original_purchase_id=p.purchase_id)
   and p.refunds_at_save_minor=(
    select coalesce(sum(refund.amount_minor),0) from public.account_movements m
    join public.transactions refund on refund.user_id=m.user_id and refund.id=m.transaction_id and refund.kind='purchase_refund'
    where m.user_id=p.user_id and m.original_purchase_id=p.purchase_id)
 ), shifts as (
  select purchase_id,sum(amount)::bigint as amount from (
   select purchase_id,-principal_minor as amount from plans where purchase_month=p_month
   union all
   select purchase_id,principal_minor/payment_count+case when n<=mod(principal_minor,payment_count) then 1 else 0 end
    +fee_minor/payment_count+case when n<=mod(fee_minor,payment_count) then 1 else 0 end
   from plans where n between 1 and payment_count
  ) s group by purchase_id
 ), weights as (
  select s.transaction_id,s.category_id,s.amount_minor,sum(s.amount_minor) over w as total,
   row_number() over (w order by s.amount_minor desc,s.category_id) as rank
  from public.reporting_purchase_categories s
  where s.user_id=(select auth.uid()) and s.transaction_id in (select purchase_id from shifts)
  window w as (partition by s.transaction_id)
 ), parts as (
  -- A split purchase shares the shift by category amount; rounding leftovers go to its largest category.
  select x.purchase_id,x.amount,w.category_id,w.rank,
   case when w.total>0 then trunc(x.amount::numeric*w.amount_minor/w.total)::bigint else 0 end as part
  from shifts x left join weights w on w.transaction_id=x.purchase_id
 )
 select p.category_id,sum(p.part+case when p.rank is null or p.rank=1
   then p.amount-(select sum(q.part) from parts q where q.purchase_id=p.purchase_id) else 0 end)::bigint
 from parts p group by p.category_id
$$;

create or replace function public.get_monthly_budget(p_month date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
 uid uuid := auth.uid();
 summary jsonb;
 total jsonb;
 breakdown jsonb;
 shift bigint;
begin
 summary := public.summarize_confirmed_purchases(p_month);
 select coalesce(sum(s.amount_minor),0) into shift from private.installment_budget_shift(p_month) s;
 select jsonb_build_object('amount_minor',amount_minor::text,'version',version) into total
 from public.monthly_budgets where user_id=uid and budget_month=p_month and category_id is null;
 select coalesce(jsonb_agg(jsonb_build_object(
  'category_id',c.id,'name',c.name,
  'spent_minor',(coalesce((expenditure.item->>'amount_minor')::bigint,0)+coalesce(moved.amount_minor,0))::text,
  'amount_minor',b.amount_minor::text,'version',b.version
 ) order by c.name,c.id),'[]'::jsonb) into breakdown
 from public.categories c
 join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id and a.currency='KRW' and a.kind='expense'
 left join public.monthly_budgets b on b.user_id=uid and b.budget_month=p_month and b.category_id=c.id
 left join lateral (
  select item from jsonb_array_elements(summary->'categories') item where item->>'id'=c.id::text
 ) expenditure on true
 left join private.installment_budget_shift(p_month) moved on moved.category_id=c.id
 where c.user_id=uid;
 return jsonb_build_object('month',summary->>'month','spent_minor',((summary->>'spending_minor')::bigint+shift)::text,
  'total',total,'categories',breakdown);
end;
$$;

revoke all on function private.installment_budget_shift(date) from public,anon;
grant execute on function private.installment_budget_shift(date) to authenticated;
