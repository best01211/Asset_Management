-- Keep previously confirmed JSON unchanged. New versions also freeze opening balances and valuation inputs.
alter function public.calculate_monthly_closing_snapshot(date) rename to monthly_statement_snapshot;
create function public.calculate_monthly_closing_snapshot(p_month date) returns jsonb
language sql stable security invoker set search_path='' as $$
 with bounds as (select p_month::timestamp at time zone 'Asia/Seoul' as lo,
 (p_month + interval '1 month') at time zone 'Asia/Seoul' as hi),
 income as (select a.id,a.name,sum(case when e.side='credit' then e.amount_minor else -e.amount_minor end)::text amount_minor,
 count(distinct t.id) count from public.transactions t join public.ledger_entries e on (t.user_id,t.id)=(e.user_id,e.transaction_id)
 join public.financial_accounts a on (e.user_id,e.account_id)=(a.user_id,a.id) cross join bounds
 where t.user_id=(select auth.uid()) and a.kind='income' and e.currency='KRW' and t.kind<>'opening_balance'
 and t.occurred_at>=lo and t.occurred_at<hi group by a.id,a.name),
 opening as (select a.id,a.name,a.kind,c.balance::text balance_minor from public.financial_accounts a cross join bounds
 cross join lateral public.calculate_account_balance(a.id,lo-interval '1 microsecond') c
 where a.user_id=(select auth.uid()) and a.kind in ('asset','liability') and a.currency='KRW' and c.balance is not null),
 activity as (select t.id,t.kind from public.transactions t cross join bounds where t.user_id=(select auth.uid())
 and t.currency='KRW' and t.occurred_at>=lo and t.occurred_at<hi),
 links as (select a.id,c.category_id from activity a join public.reporting_purchase_categories c on c.user_id=(select auth.uid()) and c.transaction_id=a.id
 where a.kind in ('purchase_cash','purchase_debit','purchase_credit') and not exists(select from public.purchase_reversals r where r.user_id=(select auth.uid()) and r.original_purchase_id=a.id)
 union all select a.id,c.category_id from activity a join public.reporting_refund_categories c on c.user_id=(select auth.uid()) and c.transaction_id=a.id where a.kind='purchase_refund'
 union all select a.id,c.category_id from activity a join public.account_movements m on m.transaction_id=a.id and m.user_id=(select auth.uid())
 join public.reporting_purchase_categories c on c.transaction_id=m.original_purchase_id and c.user_id=m.user_id
 where a.kind='purchase_refund' and not exists(select from public.refund_allocations r where r.user_id=m.user_id and r.transaction_id=a.id)
 union all select a.id,c.category_id from activity a join public.reporting_fee_categories c on c.user_id=(select auth.uid()) and c.transaction_id=a.id where a.kind='transfer_fee'),
 movements as (select e.account_id,a.kind,sum(case when (ac.kind='liability')=(e.side='credit') then e.amount_minor else -e.amount_minor end)::text amount
 from activity a join public.ledger_entries e on e.transaction_id=a.id and e.user_id=(select auth.uid())
 join public.financial_accounts ac on ac.id=e.account_id and ac.user_id=e.user_id where ac.kind in ('asset','liability') group by e.account_id,a.kind),
 book as (select public.read_investment_workspace('analysis') b)
 select public.monthly_statement_snapshot(p_month) || jsonb_build_object('policy',2,
 'category_counts',coalesce((select jsonb_object_agg(category_id,n) from (select category_id,count(distinct id) n from links group by category_id) counts),'{}'),
 'movements',coalesce((select jsonb_agg(to_jsonb(m) order by account_id,kind) from movements m),'[]'),
 'income',coalesce((select jsonb_agg(to_jsonb(i) order by id) from income i),'[]'),
 'opening',coalesce((select jsonb_agg(to_jsonb(o) order by id) from opening o),'[]'),
 'investment',jsonb_build_object('accounts',b->'accounts',
 'events',coalesce((select jsonb_agg(e order by ord) from jsonb_array_elements(b->'events') with ordinality as items(e,ord) where (e->>'at')::timestamptz<hi),'[]'),
 'quotes',coalesce((select jsonb_agg(q order by q->>'at',q->>'key') from jsonb_array_elements(b->'quotes') q where (q->>'at')::timestamptz<hi and (q->>'at')::timestamptz>=lo-interval '8 days'),'[]')))
 from bounds cross join book
$$;
revoke all on function public.calculate_monthly_closing_snapshot(date) from public,anon;
grant execute on function public.calculate_monthly_closing_snapshot(date) to authenticated;

create table public.annual_financial_closings (
 user_id uuid not null, closing_year integer not null, version integer not null,
 snapshot jsonb not null, created_at timestamptz not null default now(),
 primary key(user_id,closing_year,version)
);
alter table public.annual_financial_closings enable row level security;
revoke all on public.annual_financial_closings from public,anon,authenticated;
grant select on public.annual_financial_closings to authenticated;
create policy annual_owner on public.annual_financial_closings for select to authenticated using(user_id=(select auth.uid()));
create trigger annual_immutable before update or delete on public.annual_financial_closings for each row execute function public.prevent_purchase_reversal_change();
create function public.year_closing(p_year integer,p_version integer default null,p_expected integer default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); latest integer; saved public.annual_financial_closings%rowtype; live jsonb;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_year is null or p_year not between 1900 and extract(year from now() at time zone 'Asia/Seoul') or (p_version is not null and p_expected is not null) or p_version<1 or p_expected<0 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if p_expected is not null then
 if p_year>=extract(year from now() at time zone 'Asia/Seoul') then raise exception 'CLOSING_MONTH_IN_PROGRESS' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('annual:'||uid||':'||p_year,0));
 end if;
 select coalesce(max(c.version),0) into latest from public.annual_financial_closings c where user_id=uid and closing_year=p_year;
 if p_expected is not null and latest<>p_expected then raise exception 'CLOSING_VERSION_CONFLICT' using errcode='23505'; end if;
 select * into saved from public.annual_financial_closings where user_id=uid and closing_year=p_year and version=coalesce(p_version,latest);
 if p_version is not null and not found then raise exception 'CLOSING_VERSION_NOT_FOUND' using errcode='P0002'; end if;
 select jsonb_agg(jsonb_build_object('month',to_char(m,'YYYY-MM'),'snapshot',public.calculate_monthly_closing_snapshot(m::date),
 'version',(select coalesce(max(c.version),0) from public.monthly_financial_closings c where c.user_id=uid and c.closing_month=m::date)) order by m)
 into live from generate_series(make_date(p_year,1,1)::timestamp,least(make_date(p_year,12,1)::timestamp,now() at time zone 'Asia/Seoul'),interval '1 month') m;
 if p_expected is not null and saved.snapshot is distinct from live then
 latest:=latest+1;
 insert into public.annual_financial_closings values(uid,p_year,latest,live,now()) returning * into saved;
 end if;
 return jsonb_build_object('month',p_year::text,'latest_version',latest,'current',live,'saved',
 case when saved.version is not null then jsonb_build_object('version',saved.version,'created_at',saved.created_at,'snapshot',saved.snapshot) end,
 'changed',case when saved.version is not null then saved.snapshot is distinct from live end);
end $$;
revoke all on function public.year_closing(integer,integer,integer) from public,anon;
grant execute on function public.year_closing(integer,integer,integer) to authenticated;

create table public.financial_report_files (
 id uuid primary key, user_id uuid not null default auth.uid(), period text not null, version integer,
 template text not null, format text not null check(format in ('pdf','xlsx','csv')), sections jsonb not null,
 rows jsonb not null, file_data text not null, created_at timestamptz not null default now()
);
create index financial_reports_period on public.financial_report_files(user_id,period,created_at desc);
alter table public.financial_report_files enable row level security;
revoke all on public.financial_report_files from public,anon,authenticated;
grant select,insert on public.financial_report_files to authenticated;
create policy files_read on public.financial_report_files for select to authenticated using(user_id=(select auth.uid()));
create policy files_create on public.financial_report_files for insert to authenticated with check(user_id=(select auth.uid()));
create trigger files_immutable before update or delete on public.financial_report_files for each row execute function public.prevent_purchase_reversal_change();

alter table public.financial_report_files add column data_as_of timestamptz not null default now(),
 add column generation_method text not null default 'manual' check(generation_method in ('manual','automatic')),
 add column policy integer not null default 2,
 add constraint report_period_valid check(period ~ '^[0-9]{4}(-(0[1-9]|1[0-2]))?$');
create table public.financial_report_downloads (
 user_id uuid not null default auth.uid(),report_id uuid not null references public.financial_report_files(id),
 accessed_at timestamptz not null default now()
);
alter table public.financial_report_downloads enable row level security;
revoke all on public.financial_report_downloads from public,anon,authenticated;
grant insert,select on public.financial_report_downloads to authenticated;
create policy download_read on public.financial_report_downloads for select to authenticated using(user_id=(select auth.uid()));
create policy download_own on public.financial_report_downloads for insert to authenticated with check(user_id=(select auth.uid()) and exists(select from public.financial_report_files f where f.id=report_id and f.user_id=(select auth.uid())));
create function public.list_financial_report_files(p_period text,p_format text,p_template text,p_method text,p_search text,p_history boolean,p_offset integer)
returns setof jsonb language sql stable security invoker set search_path='' as $$
 with ranked as (select id,period,version,template,format,sections,rows,created_at,data_as_of,generation_method,
 row_number() over(partition by template order by created_at desc,id) as rank
 from public.financial_report_files where user_id=(select auth.uid()) and period=p_period and (p_format='' or format=p_format)
 and (p_template='' or template=p_template) and (p_method='' or generation_method=p_method)
 and strpos(lower(period||' '||template||' '||format),lower(p_search))>0)
 select to_jsonb(r)-'rank' from ranked r where p_history or rank=1 order by created_at desc,id limit 20 offset greatest(p_offset,0)
$$;
revoke all on function public.list_financial_report_files(text,text,text,text,text,boolean,integer) from public,anon;
grant execute on function public.list_financial_report_files(text,text,text,text,text,boolean,integer) to authenticated;

-- Confirmation metadata is separate from the immutable source snapshots.
create table public.closing_confirmations (
 user_id uuid not null, period text not null, version integer not null, previous_version integer,
 confirmed_at timestamptz not null default now(), policy integer not null default 2,
 changed_sources jsonb not null, primary key(user_id,period,version)
);
alter table public.closing_confirmations enable row level security;
revoke all on public.closing_confirmations from public,anon,authenticated;
grant select on public.closing_confirmations to authenticated;
create policy confirmations_read on public.closing_confirmations for select to authenticated using(user_id=(select auth.uid()));
create function private.audit_period_confirmation() returns trigger language plpgsql set search_path='' as $$
declare p text; prior jsonb; changes jsonb;
begin
 if tg_table_name='annual_financial_closings' then
 p:=new.closing_year::text;
 select snapshot into prior from public.annual_financial_closings where user_id=new.user_id and closing_year=new.closing_year and version=new.version-1;
 select coalesce(jsonb_agg(item->>'month' order by item->>'month'),'[]') into changes from jsonb_array_elements(new.snapshot) item
 where not exists(select from jsonb_array_elements(prior) as previous_month(value) where previous_month.value=item);
 else
 p:=to_char(new.closing_month,'YYYY-MM');
 select snapshot into prior from public.monthly_financial_closings where user_id=new.user_id and closing_month=new.closing_month and version=new.version-1;
 select coalesce(jsonb_agg(key order by key),'[]') into changes from jsonb_each(new.snapshot) where value is distinct from prior->key;
 end if;
 insert into public.closing_confirmations(user_id,period,version,previous_version,confirmed_at,changed_sources)
 values(new.user_id,p,new.version,nullif(new.version-1,0),new.created_at,changes);
 return new;
end $$;
create trigger record_monthly_confirmation after insert on public.monthly_financial_closings for each row execute function private.audit_period_confirmation();
create trigger record_annual_confirmation after insert on public.annual_financial_closings for each row execute function private.audit_period_confirmation();
