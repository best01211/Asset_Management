-- Q55 follow-up: securities dividends are recorded on the investment screen only.
-- Reports already add investment dividends to income, so the catalog's 배당금 income category (investment/2)
-- no longer accepts new receipts or recurring incomes. Receipts recorded before stay as they are.

create function private.reject_dividend_income() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if exists (select 1 from public.categories c where c.user_id=new.user_id and c.id=new.category_id and c.system_key='investment/2') then
  raise exception 'INCOME_CATEGORY_DIVIDEND' using errcode='22023';
 end if;
 return new;
end;
$$;
revoke all on function private.reject_dividend_income() from public,anon,authenticated;

create trigger income_records_no_dividend before insert on public.income_records
 for each row execute function private.reject_dividend_income();
create trigger recurring_incomes_no_dividend before insert or update of category_id on public.recurring_incomes
 for each row execute function private.reject_dividend_income();

-- Same as before; each category says whether it is kept for the investment screen.
create or replace function public.income_workspace(p_month date) returns jsonb
language sql stable security invoker set search_path='' as $$
 with bounds as (select (date_trunc('month',p_month)::date - interval '11 months')::timestamp at time zone 'Asia/Seoul' as lo,
  (date_trunc('month',p_month)::date + interval '1 month')::timestamp at time zone 'Asia/Seoul' as hi)
 select jsonb_build_object(
  'categories',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'group',g.name,
    'investment_only',coalesce(c.system_key='investment/2',false)) order by g.sort_order,c.sort_order,c.id)
   from public.categories c join public.category_groups g on g.user_id=c.user_id and g.id=c.parent_id
   where c.user_id=(select auth.uid()) and c.transaction_type='income' and c.is_active),'[]'),
  'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.created_at,a.id)
   from public.financial_accounts a where a.user_id=(select auth.uid()) and a.kind='asset' and a.currency='KRW' and a.active
    and not exists (select 1 from public.loans l where l.user_id=a.user_id and l.account_id=a.id)),'[]'),
  'recurring',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'category_id',r.category_id,'account_id',r.account_id,
    'amount_minor',r.amount_minor::text,'day_of_month',r.day_of_month,'starts_on',r.starts_on,'active',r.active,'version',r.version)
    order by r.active desc,r.day_of_month,r.name)
   from public.recurring_incomes r where r.user_id=(select auth.uid())),'[]'),
  'records',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'transaction_id',i.transaction_id,'category_id',i.category_id,
    'account_id',i.account_id,'amount_minor',i.amount_minor::text,'received_at',i.received_at,'payer',i.payer,'memo',i.memo,
    'recurring_id',i.recurring_id,'recurring_month',to_char(i.recurring_month,'YYYY-MM'),'reversed',v.id is not null,'reversal_reason',v.reason)
    order by i.received_at desc,i.id)
   from public.income_records i cross join bounds
   left join public.income_reversals v on v.user_id=i.user_id and v.income_id=i.id
   where i.user_id=(select auth.uid()) and i.received_at>=bounds.lo and i.received_at<bounds.hi),'[]'))
$$;
revoke all on function public.income_workspace(date) from public,anon;
grant execute on function public.income_workspace(date) to authenticated;
