-- The original calculation stays available to the invoker with its existing RLS.
alter function public.calculate_monthly_closing_snapshot(date) rename to monthly_closing_ledger_snapshot;
create function public.calculate_monthly_closing_snapshot(p_month date) returns jsonb
language sql stable security invoker set search_path='' as $$
 select public.monthly_closing_ledger_snapshot(p_month) ||
 jsonb_build_object('statements',public.list_card_statements(p_month))
$$;
revoke all on function public.calculate_monthly_closing_snapshot(date) from public,anon;
grant execute on function public.calculate_monthly_closing_snapshot(date) to authenticated;
