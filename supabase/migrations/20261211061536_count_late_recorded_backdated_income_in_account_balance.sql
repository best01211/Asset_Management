-- A receipt posted after the opening snapshot must affect the account balance,
-- even when its actual receipt time was entered before the snapshot's timestamp.
-- Keep older income already represented in the opening amount excluded.
create or replace function public.calculate_account_balance(p_account_id uuid,p_at timestamptz)
returns table (purchase_change numeric,ledger_change numeric,balance numeric)
language sql stable set search_path = '' as $$
 select coalesce(sum(changes.impact) filter(where changes.kind in ('purchase_credit','purchase_debit','purchase_cash')),0),
  coalesce(sum(changes.impact),0),b.amount_minor+coalesce(sum(changes.impact),0)
 from public.account_opening_balances b
 join public.financial_accounts a on a.user_id=b.user_id and a.id=b.account_id
 left join lateral (
  select case when (a.kind='asset' and e.side='debit') or (a.kind='liability' and e.side='credit')
   then e.amount_minor else -e.amount_minor end as impact,t.kind
  from public.ledger_entries e join public.transactions t on t.user_id=e.user_id and t.id=e.transaction_id
  where e.user_id=a.user_id and e.account_id=a.id and t.currency='KRW' and t.kind<>'opening_balance'
   and t.occurred_at<=p_at
   and (
    t.occurred_at>=b.effective_at
    or (t.kind in ('income','income_reversal') and t.created_at>b.created_at)
   )
 ) changes on true
 where b.user_id=(select auth.uid()) and b.account_id=p_account_id and b.effective_at<=p_at
 group by b.amount_minor;
$$;
