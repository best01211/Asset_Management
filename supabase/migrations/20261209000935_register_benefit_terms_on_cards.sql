-- Benefit terms reference payment_cards since 20261207063050_payment_cards. The legacy register
-- path still looked the card up among liability accounts, so a liability account without a card
-- failed on the foreign key and a check card was refused. Look the card up where the terms point.
create or replace function public.register_card_benefit_terms(
 p_card_id uuid,p_request_id uuid,p_effective_from date,p_effective_until date,p_source text,
 p_category_id uuid,p_rate_bps integer,p_prior_spend_minor text,p_monthly_cap_minor text
) returns integer language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 prior public.card_benefit_terms%rowtype;
 next_version integer;
 source_text text := btrim(p_source);
 threshold bigint;
 cap bigint;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_card_id is null or p_request_id is null or p_effective_from is null
  or p_effective_from not between date '1900-01-01' and date '9998-12-31'
  or (p_effective_until is not null and p_effective_until not between p_effective_from and date '9998-12-31')
  or source_text is null or length(source_text) not between 1 and 200
  or p_rate_bps is null or p_rate_bps not between 1 and 10000
  or p_prior_spend_minor is null or p_prior_spend_minor !~ '^(0|[1-9][0-9]{0,18})$'
  or (p_monthly_cap_minor is not null and p_monthly_cap_minor !~ '^(0|[1-9][0-9]{0,18})$') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 threshold := p_prior_spend_minor::bigint;
 cap := p_monthly_cap_minor::bigint;

 perform pg_advisory_xact_lock(hashtextextended('benefit:'||uid::text||':'||p_request_id::text,0));
 select * into prior from public.card_benefit_terms t where t.user_id=uid and t.request_id=p_request_id;
 if found then
  if (prior.card_id,prior.effective_from,prior.effective_until,prior.source,prior.category_id,
      prior.rate_bps,prior.prior_spend_minor,prior.monthly_cap_minor)
   is distinct from (p_card_id,p_effective_from,p_effective_until,source_text,p_category_id,p_rate_bps,threshold,cap) then
   raise exception 'CARD_BENEFIT_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return prior.version;
 end if;
 perform 1 from public.payment_cards c where c.user_id=uid and c.id=p_card_id and c.active for update;
 if not found then raise exception 'BENEFIT_CARD_NOT_FOUND' using errcode='P0002'; end if;
 if p_category_id is not null and not exists (
  select 1 from public.categories c join public.financial_accounts a
    on a.user_id=c.user_id and a.id=c.expense_account_id and a.kind='expense' and a.currency='KRW'
  where c.user_id=uid and c.id=p_category_id
 ) then raise exception 'BENEFIT_CATEGORY_NOT_FOUND' using errcode='P0002'; end if;

 select coalesce(max(t.version),0)+1 into next_version
 from public.card_benefit_terms t where t.user_id=uid and t.card_id=p_card_id;
 insert into public.card_benefit_terms(user_id,card_id,version,request_id,effective_from,effective_until,source,
  category_id,rate_bps,prior_spend_minor,monthly_cap_minor)
 values(uid,p_card_id,next_version,p_request_id,p_effective_from,p_effective_until,source_text,
  p_category_id,p_rate_bps,threshold,cap);
 return next_version;
end;
$$;
