-- Budgets count each installment bill in the month it was spent: the month before it is billed, never before the
-- purchase month. A plan billed from the next month therefore puts bill 1 in the purchase month and leaves the last
-- bill month empty; a plan billed from the purchase month puts bills 1 and 2 in the purchase month.
-- The purchase month still drops the planned principal, and a reversed plan or one refunded after it was saved
-- (needs review) shifts nothing. The ledger summary, settlements and card statements keep their own months.
create or replace function private.installment_budget_shift(p_month date) returns table(category_id uuid,amount_minor bigint)
language sql stable set search_path='' as $$
 with plans as (
  select p.purchase_id,p.first_month,p.payment_count,p.principal_minor,p.fee_minor,
   date_trunc('month',t.occurred_at at time zone 'Asia/Seoul')::date as purchase_month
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
   select pl.purchase_id,pl.principal_minor/pl.payment_count+case when b.n<=mod(pl.principal_minor,pl.payment_count) then 1 else 0 end
    +pl.fee_minor/pl.payment_count+case when b.n<=mod(pl.fee_minor,pl.payment_count) then 1 else 0 end
   from plans pl
   cross join lateral generate_series(1,pl.payment_count) b(n)
   where greatest((pl.first_month+make_interval(months=>b.n-2))::date,pl.purchase_month)=p_month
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
