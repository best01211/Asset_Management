-- Q65, Q73: savings goals and a monthly savings plan.
-- A goal earmarks money held in one KRW asset account. Contributions are append-only earmark records,
-- not ledger postings: moving real money between accounts stays an own transfer in the ledger.

create table public.savings_goals (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 request_id uuid not null,
 name text not null check (length(trim(name)) between 1 and 100),
 target_minor bigint not null check (target_minor>0),
 target_date date check (target_date between date '1900-01-01' and date '9990-12-31'),
 account_id uuid not null,
 status text not null default 'active' check (status in ('active','achieved','closed')),
 version integer not null default 1 check (version>=1),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(user_id,id),
 unique(user_id,request_id),
 foreign key(user_id,account_id) references public.financial_accounts(user_id,id)
);

create table public.goal_contributions (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 goal_id uuid not null,
 request_id uuid not null,
 amount_minor bigint not null check (amount_minor<>0),
 contributed_on date not null check (contributed_on between date '1900-01-01' and date '9990-12-31'),
 note text not null default '' check (length(note)<=200),
 created_at timestamptz not null default now(),
 unique(user_id,request_id),
 foreign key(user_id,goal_id) references public.savings_goals(user_id,id)
);
create index goal_contributions_goal_idx on public.goal_contributions(user_id,goal_id,contributed_on);

create table public.savings_settings (
 user_id uuid primary key,
 monthly_income_minor bigint check (monthly_income_minor>=0),
 version integer not null default 1 check (version>=1),
 updated_at timestamptz not null default now()
);

alter table public.savings_goals enable row level security;
alter table public.goal_contributions enable row level security;
alter table public.savings_settings enable row level security;
revoke all on public.savings_goals,public.goal_contributions,public.savings_settings from public,anon,authenticated;
grant select on public.savings_goals,public.goal_contributions,public.savings_settings to authenticated;
create policy savings_goals_owner_read on public.savings_goals for select to authenticated using ((select auth.uid())=user_id);
create policy goal_contributions_owner_read on public.goal_contributions for select to authenticated using ((select auth.uid())=user_id);
create policy savings_settings_owner_read on public.savings_settings for select to authenticated using ((select auth.uid())=user_id);
create trigger goal_contributions_immutable before update or delete on public.goal_contributions
 for each row execute function public.reject_ledger_mutation();
create trigger goal_contributions_no_truncate before truncate on public.goal_contributions
 for each statement execute function public.reject_ledger_mutation();

create function private.goal_amount(p jsonb,p_key text) returns bigint
language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p->p_key)='string' and p->>p_key ~ '^[1-9][0-9]{0,15}$' then (p->>p_key)::bigint end
$$;

create function private.goal_saved(p_user uuid,p_goal uuid) returns bigint
language sql stable set search_path='' as $$
 select coalesce(sum(amount_minor),0)::bigint from public.goal_contributions where user_id=p_user and goal_id=p_goal
$$;

create function public.create_savings_goal(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 request uuid;
 goal_name text := private.loan_text(p,'name',100);
 target bigint := private.goal_amount(p,'target_minor');
 initial bigint := case when p->'initial_minor' is null or jsonb_typeof(p->'initial_minor')='null' then 0
  else private.goal_amount(p,'initial_minor') end;
 due date;
 account uuid;
 new_goal uuid;
 previous public.savings_goals%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  due := case when jsonb_typeof(p->'target_date')='string' then (p->>'target_date')::date end;
  account := (p->>'account_id')::uuid;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if request is null or goal_name is null or target is null or initial is null or account is null
  or coalesce(jsonb_typeof(p->'target_date'),'null') not in ('string','null')
  or (due is not null and (due not between date '1900-01-01' and date '9990-12-31' or due<(statement_timestamp() at time zone 'Asia/Seoul')::date)) then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;

 perform pg_advisory_xact_lock(hashtextextended('goal_request:'||uid::text||':'||request::text,0));
 select * into previous from public.savings_goals where user_id=uid and request_id=request;
 if found then
  -- A goal edited since creation may legitimately differ; compare only the untouched first version.
  if previous.version=1 and (previous.name<>goal_name or previous.target_minor<>target or previous.account_id<>account
   or previous.target_date is distinct from due) then
   raise exception 'GOAL_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('goal_id',previous.id,'replayed',true);
 end if;

 perform 1 from public.financial_accounts where user_id=uid and id=account and kind='asset' and currency='KRW' and active;
 if not found then raise exception 'GOAL_ACCOUNT_INVALID' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('goal_names:'||uid::text,0));
 if exists (select 1 from public.savings_goals g where g.user_id=uid and g.status<>'closed' and lower(g.name)=lower(goal_name)) then
  raise exception 'GOAL_NAME_TAKEN' using errcode='23505';
 end if;

 insert into public.savings_goals(user_id,request_id,name,target_minor,target_date,account_id)
 values(uid,request,goal_name,target,due,account) returning id into new_goal;
 if initial>0 then
  insert into public.goal_contributions(user_id,goal_id,request_id,amount_minor,contributed_on,note)
  values(uid,new_goal,md5('goal-initial:'||request::text)::uuid,initial,(statement_timestamp() at time zone 'Asia/Seoul')::date,'시작 금액');
 end if;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'savings_goal',new_goal,'create',jsonb_build_object('target_minor',target::text,'target_date',due,'account_id',account,'initial_minor',initial::text));
 return jsonb_build_object('goal_id',new_goal,'replayed',false);
end;
$$;

create function public.update_savings_goal(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 goal public.savings_goals%rowtype;
 goal_id uuid;
 expected integer;
 goal_name text := private.loan_text(p,'name',100);
 target bigint := private.goal_amount(p,'target_minor');
 due date;
 next_status text := p->>'status';
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  goal_id := (p->>'goal_id')::uuid;
  expected := case when p->>'expected_version' ~ '^[1-9][0-9]{0,8}$' then (p->>'expected_version')::integer end;
  due := case when jsonb_typeof(p->'target_date')='string' then (p->>'target_date')::date end;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if goal_id is null or expected is null or goal_name is null or target is null
  or next_status is null or next_status not in ('active','achieved','closed')
  or coalesce(jsonb_typeof(p->'target_date'),'null') not in ('string','null')
  or (due is not null and due not between date '1900-01-01' and date '9990-12-31') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 select * into goal from public.savings_goals g where g.user_id=uid and g.id=goal_id for update;
 if not found then raise exception 'GOAL_NOT_FOUND' using errcode='P0002'; end if;
 if goal.version<>expected then raise exception 'GOAL_VERSION_CONFLICT' using errcode='40001'; end if;
 perform pg_advisory_xact_lock(hashtextextended('goal_names:'||uid::text,0));
 if next_status<>'closed' and exists (select 1 from public.savings_goals g where g.user_id=uid and g.id<>goal.id
  and g.status<>'closed' and lower(g.name)=lower(goal_name)) then
  raise exception 'GOAL_NAME_TAKEN' using errcode='23505';
 end if;
 update public.savings_goals set name=goal_name,target_minor=target,target_date=due,status=next_status,
  version=version+1,updated_at=statement_timestamp() where user_id=uid and id=goal.id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'savings_goal',goal.id,'update',jsonb_build_object(
  'before',jsonb_build_object('name',goal.name,'target_minor',goal.target_minor::text,'target_date',goal.target_date,'status',goal.status),
  'after',jsonb_build_object('name',goal_name,'target_minor',target::text,'target_date',due,'status',next_status)));
 return jsonb_build_object('goal_id',goal.id,'version',goal.version+1);
end;
$$;

create function public.record_goal_contribution(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 request uuid;
 goal public.savings_goals%rowtype;
 goal_id uuid;
 amount bigint;
 day date;
 memo text := coalesce(case when jsonb_typeof(p->'note')='string' then trim(p->>'note') end,'');
 saved bigint;
 new_id uuid;
 previous public.goal_contributions%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  goal_id := (p->>'goal_id')::uuid;
  amount := case when jsonb_typeof(p->'amount_minor')='string' and p->>'amount_minor' ~ '^-?[1-9][0-9]{0,15}$' then (p->>'amount_minor')::bigint end;
  day := (p->>'contributed_on')::date;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if request is null or goal_id is null or amount is null or day is null or length(memo)>200
  or day<date '1900-01-01' or day>(statement_timestamp() at time zone 'Asia/Seoul')::date then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 select * into goal from public.savings_goals g where g.user_id=uid and g.id=goal_id for update;
 if not found then raise exception 'GOAL_NOT_FOUND' using errcode='P0002'; end if;
 select * into previous from public.goal_contributions where user_id=uid and request_id=request;
 if found then
  if previous.goal_id<>goal.id or previous.amount_minor<>amount or previous.contributed_on<>day or previous.note<>memo then
   raise exception 'GOAL_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('contribution_id',previous.id,'saved_minor',private.goal_saved(uid,goal.id)::text,'replayed',true);
 end if;
 if goal.status<>'active' then raise exception 'GOAL_NOT_ACTIVE' using errcode='22023'; end if;
 saved := private.goal_saved(uid,goal.id);
 if saved+amount<0 then raise exception 'GOAL_WITHDRAWAL_EXCEEDS_SAVED' using errcode='22023'; end if;
 insert into public.goal_contributions(user_id,goal_id,request_id,amount_minor,contributed_on,note)
 values(uid,goal.id,request,amount,day,memo) returning id into new_id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'savings_goal',goal.id,case when amount>0 then 'contribute' else 'withdraw' end,
  jsonb_build_object('contribution_id',new_id,'amount_minor',amount::text,'contributed_on',day));
 return jsonb_build_object('contribution_id',new_id,'saved_minor',(saved+amount)::text,'replayed',false);
end;
$$;

create function public.save_savings_settings(p_monthly_income text,p_expected_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 income bigint;
 current_version integer;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if (p_monthly_income is not null and p_monthly_income !~ '^(0|[1-9][0-9]{0,15})$') or p_expected_version is null or p_expected_version<0 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 income := p_monthly_income::bigint;
 perform pg_advisory_xact_lock(hashtextextended('savings_settings:'||uid::text,0));
 select version into current_version from public.savings_settings where user_id=uid;
 if coalesce(current_version,0)<>p_expected_version then raise exception 'SETTINGS_VERSION_CONFLICT' using errcode='40001'; end if;
 insert into public.savings_settings(user_id,monthly_income_minor) values(uid,income)
 on conflict(user_id) do update set monthly_income_minor=excluded.monthly_income_minor,
  version=public.savings_settings.version+1,updated_at=statement_timestamp();
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'savings_settings',uid,'update',jsonb_build_object('monthly_income_minor',income::text));
 return jsonb_build_object('version',coalesce(current_version,0)+1);
end;
$$;

-- Everything the goals screen needs: goals with saved totals, contributions, savings accounts,
-- the plan settings and twelve months of ledger spending ending with p_month (Seoul months).
create function public.goals_workspace(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
 with months as (
  select (date_trunc('month',p_month) - make_interval(months=>n))::date as m from generate_series(0,11) n
 ), spending as (
  select to_char(m.m,'YYYY-MM') as month,
   coalesce(sum(case when e.side='debit' then e.amount_minor else -e.amount_minor end),0)::text as amount_minor
  from months m
  left join public.transactions t on t.user_id=(select auth.uid()) and t.kind<>'opening_balance'
   and t.occurred_at>=m.m::timestamp at time zone 'Asia/Seoul' and t.occurred_at<(m.m+interval '1 month')::timestamp at time zone 'Asia/Seoul'
  left join public.ledger_entries e on e.user_id=t.user_id and e.transaction_id=t.id and e.currency='KRW'
   and exists(select 1 from public.financial_accounts a where a.user_id=e.user_id and a.id=e.account_id and a.kind='expense')
  group by m.m
 )
 select jsonb_build_object(
  'goals',coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'target_minor',g.target_minor::text,
    'target_date',g.target_date,'account_id',g.account_id,'status',g.status,'version',g.version,
    'created_on',(g.created_at at time zone 'Asia/Seoul')::date,'saved_minor',(select coalesce(sum(c.amount_minor),0)::text from public.goal_contributions c where c.user_id=g.user_id and c.goal_id=g.id))
    order by g.status='closed',g.target_date nulls last,g.created_at) from public.savings_goals g where g.user_id=(select auth.uid())),'[]'),
  'contributions',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'goal_id',c.goal_id,'amount_minor',c.amount_minor::text,
    'contributed_on',c.contributed_on,'note',c.note) order by c.contributed_on,c.created_at)
    from public.goal_contributions c where c.user_id=(select auth.uid())),'[]'),
  'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'balance_minor',b.balance_minor) order by a.name,a.id)
    from public.financial_accounts a left join public.list_account_balances() b on b.id=a.id
    where a.user_id=(select auth.uid()) and a.kind='asset' and a.currency='KRW' and a.active),'[]'),
  'settings',(select jsonb_build_object('monthly_income_minor',s.monthly_income_minor::text,'version',s.version)
    from public.savings_settings s where s.user_id=(select auth.uid())),
  'spending',(select jsonb_agg(jsonb_build_object('month',s.month,'amount_minor',s.amount_minor) order by s.month) from spending s))
$$;

revoke all on function private.goal_amount(jsonb,text),private.goal_saved(uuid,uuid) from public,anon,authenticated;
revoke all on function public.create_savings_goal(jsonb),public.update_savings_goal(jsonb),public.record_goal_contribution(jsonb),
 public.save_savings_settings(text,integer),public.goals_workspace(date) from public,anon;
grant execute on function public.create_savings_goal(jsonb),public.update_savings_goal(jsonb),public.record_goal_contribution(jsonb),
 public.save_savings_settings(text,integer),public.goals_workspace(date) to authenticated;
