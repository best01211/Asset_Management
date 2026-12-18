-- The home and budget screens split this month's confirmed spending into the installment bills counted this month
-- (billed next month) and everything else, so get_monthly_budget also reports the bills on their own.
-- The rule is unchanged: each bill counts the month before it is billed, never before the purchase month, and the
-- purchase month drops the planned principal. The moves behind the per-category shift now come from one function.
create function private.installment_budget_moves(p_month date) returns table(purchase_id uuid,amount_minor bigint,is_bill boolean)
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
 )
 select purchase_id,-principal_minor,false from plans where purchase_month=p_month
 union all
 select pl.purchase_id,(pl.principal_minor/pl.payment_count+case when b.n<=mod(pl.principal_minor,pl.payment_count) then 1 else 0 end
   +pl.fee_minor/pl.payment_count+case when b.n<=mod(pl.fee_minor,pl.payment_count) then 1 else 0 end)::bigint,true
 from plans pl
 cross join lateral generate_series(1,pl.payment_count) b(n)
 where greatest((pl.first_month+make_interval(months=>b.n-2))::date,pl.purchase_month)=p_month
$$;
revoke all on function private.installment_budget_moves(date) from public,anon;
grant execute on function private.installment_budget_moves(date) to authenticated;

create or replace function private.installment_budget_shift(p_month date) returns table(category_id uuid,amount_minor bigint)
language sql stable set search_path='' as $$
 with shifts as (
  select m.purchase_id,sum(m.amount_minor)::bigint as amount from private.installment_budget_moves(p_month) m group by m.purchase_id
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

-- Same as 20261210120000 plus installment_minor: the bills counted in p_month, already inside spent_minor.
create or replace function public.get_monthly_budget(p_month date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
 uid uuid := auth.uid();
 summary jsonb;
 total jsonb;
 shift bigint;
 bills bigint;
 category_rows jsonb;
 group_rows jsonb;
begin
 summary := public.summarize_confirmed_purchases(p_month);
 select coalesce(sum(s.amount_minor),0) into shift from private.installment_budget_shift(p_month) s;
 select coalesce(sum(m.amount_minor),0) into bills from private.installment_budget_moves(p_month) m where m.is_bill;
 select jsonb_build_object('amount_minor',amount_minor::text,'version',version) into total
 from public.monthly_budgets where user_id=uid and budget_month=p_month and group_id is null;
 with spent as (
  select c.id,c.name,c.parent_id,c.sort_order,c.is_active,
   coalesce((expenditure.item->>'amount_minor')::bigint,0)+coalesce(moved.amount_minor,0) as amount
  from public.categories c
  join public.financial_accounts a on a.user_id=c.user_id and a.id=c.expense_account_id and a.currency='KRW' and a.kind='expense'
  left join lateral (
   select item from jsonb_array_elements(summary->'categories') item where item->>'id'=c.id::text
  ) expenditure on true
  left join private.installment_budget_shift(p_month) moved on moved.category_id=c.id
  where c.user_id=uid
 ), groups as (
  select g.id,g.name,g.sort_order,coalesce(sum(s.amount),0) as amount,b.amount_minor as budget,b.version
  from public.category_groups g
  left join spent s on s.parent_id=g.id
  left join public.monthly_budgets b on b.user_id=uid and b.budget_month=p_month and b.group_id=g.id
  where g.user_id=uid and g.transaction_type='expense'
  group by g.id,g.name,g.sort_order,b.amount_minor,b.version
  having count(s.id)>0 or b.version is not null
 )
 select (select coalesce(jsonb_agg(jsonb_build_object('category_id',s.id,'name',s.name,'group_id',s.parent_id,
    'is_active',s.is_active,'spent_minor',s.amount::text,'amount_minor',null,'version',null)
    order by g.sort_order,s.sort_order,s.name,s.id),'[]'::jsonb)
   from spent s join public.category_groups g on g.user_id=uid and g.id=s.parent_id),
  (select coalesce(jsonb_agg(jsonb_build_object('group_id',id,'name',name,'sort_order',sort_order,
    'spent_minor',amount::text,'amount_minor',budget::text,'version',version) order by sort_order,name,id),'[]'::jsonb) from groups)
 into category_rows,group_rows;
 return jsonb_build_object('month',summary->>'month','spent_minor',((summary->>'spending_minor')::bigint+shift)::text,
  'installment_minor',bills::text,'total',total,'groups',group_rows,'categories',category_rows);
end;
$$;
