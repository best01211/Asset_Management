-- Q65 follow-up: a goal contribution can move the money in the ledger too.
-- With transfer_account_id, saving posts an own transfer from that account into the goal's account,
-- and withdrawing posts one from the goal's account back to it. Without it the record stays an earmark only.

alter table public.goal_contributions add column transfer_id uuid,
 add constraint goal_contributions_transfer_unique unique(user_id,transfer_id),
 add constraint goal_contributions_transfer_fk foreign key(user_id,transfer_id) references public.transactions(user_id,id);

-- The other account of a contribution's transfer: the source when saving, the destination when withdrawing.
create function private.goal_transfer_account(p_user uuid,p_transfer uuid,p_amount bigint) returns uuid
language sql stable set search_path='' as $$
 select case when p_amount>0 then m.credit_account_id else m.debit_account_id end
 from public.account_movements m where m.user_id=p_user and m.transaction_id=p_transfer
$$;
revoke all on function private.goal_transfer_account(uuid,uuid,bigint) from public,anon,authenticated;

create or replace function public.record_goal_contribution(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 request uuid;
 goal public.savings_goals%rowtype;
 goal_id uuid;
 amount bigint;
 day date;
 other uuid;
 memo text := coalesce(case when jsonb_typeof(p->'note')='string' then trim(p->>'note') end,'');
 today date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
 saved bigint;
 new_id uuid;
 transfer uuid;
 movement jsonb;
 previous public.goal_contributions%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 begin
  request := (p->>'request_id')::uuid;
  goal_id := (p->>'goal_id')::uuid;
  amount := case when jsonb_typeof(p->'amount_minor')='string' and p->>'amount_minor' ~ '^-?[1-9][0-9]{0,15}$' then (p->>'amount_minor')::bigint end;
  day := (p->>'contributed_on')::date;
  other := case when jsonb_typeof(p->'transfer_account_id')='string' then (p->>'transfer_account_id')::uuid end;
 exception when others then raise exception 'INVALID_INPUT' using errcode='22023';
 end;
 if request is null or goal_id is null or amount is null or day is null or length(memo)>200
  or coalesce(jsonb_typeof(p->'transfer_account_id'),'null') not in ('string','null')
  or day<date '1900-01-01' or day>today then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 select * into goal from public.savings_goals g where g.user_id=uid and g.id=goal_id for update;
 if not found then raise exception 'GOAL_NOT_FOUND' using errcode='P0002'; end if;
 select * into previous from public.goal_contributions where user_id=uid and request_id=request;
 if found then
  if previous.goal_id<>goal.id or previous.amount_minor<>amount or previous.contributed_on<>day or previous.note<>memo
   or private.goal_transfer_account(uid,previous.transfer_id,previous.amount_minor) is distinct from other then
   raise exception 'GOAL_REQUEST_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('contribution_id',previous.id,'saved_minor',private.goal_saved(uid,goal.id)::text,
   'transfer_id',previous.transfer_id,'replayed',true);
 end if;
 if goal.status<>'active' then raise exception 'GOAL_NOT_ACTIVE' using errcode='22023'; end if;
 saved := private.goal_saved(uid,goal.id);
 if saved+amount<0 then raise exception 'GOAL_WITHDRAWAL_EXCEEDS_SAVED' using errcode='22023'; end if;

 if other is not null then
  if other=goal.account_id then raise exception 'GOAL_TRANSFER_ACCOUNT_INVALID' using errcode='22023'; end if;
  perform 1 from public.financial_accounts a where a.user_id=uid and a.id=other and a.kind='asset' and a.currency='KRW' and a.active;
  if not found then raise exception 'GOAL_TRANSFER_ACCOUNT_INVALID' using errcode='22023'; end if;
  -- Today keeps the current time; an earlier day is booked at noon (Seoul) so it lands on that calendar day.
  movement := public.post_account_movement('own_transfer',abs(amount)::text,
   case when day=today then statement_timestamp() else (day+time '12:00') at time zone 'Asia/Seoul' end,
   md5('goal-transfer:'||uid::text||':'||request::text)::uuid,
   case when amount>0 then other else goal.account_id end,
   case when amount>0 then goal.account_id else other end);
  transfer := (movement->>'transaction_id')::uuid;
 end if;

 insert into public.goal_contributions(user_id,goal_id,request_id,amount_minor,contributed_on,note,transfer_id)
 values(uid,goal.id,request,amount,day,memo,transfer) returning id into new_id;
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'savings_goal',goal.id,case when amount>0 then 'contribute' else 'withdraw' end,
  jsonb_build_object('contribution_id',new_id,'amount_minor',amount::text,'contributed_on',day,'transfer_id',transfer));
 return jsonb_build_object('contribution_id',new_id,'saved_minor',(saved+amount)::text,'transfer_id',transfer,'replayed',false);
end;
$$;

-- Same as before, with each contribution's transfer and the other account of that transfer.
create or replace function public.goals_workspace(p_month date) returns jsonb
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
    'contributed_on',c.contributed_on,'note',c.note,'transfer_id',c.transfer_id,
    'transfer_account_id',case when c.amount_minor>0 then m.credit_account_id else m.debit_account_id end) order by c.contributed_on,c.created_at)
    from public.goal_contributions c
    left join public.account_movements m on m.user_id=c.user_id and m.transaction_id=c.transfer_id
    where c.user_id=(select auth.uid())),'[]'),
  'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'balance_minor',b.balance_minor) order by a.name,a.id)
    from public.financial_accounts a left join public.list_account_balances() b on b.id=a.id
    where a.user_id=(select auth.uid()) and a.kind='asset' and a.currency='KRW' and a.active),'[]'),
  'settings',(select jsonb_build_object('monthly_income_minor',s.monthly_income_minor::text,'version',s.version)
    from public.savings_settings s where s.user_id=(select auth.uid())),
  'spending',(select jsonb_agg(jsonb_build_object('month',s.month,'amount_minor',s.amount_minor) order by s.month) from spending s))
$$;

revoke all on function public.record_goal_contribution(jsonb),public.goals_workspace(date) from public,anon;
grant execute on function public.record_goal_contribution(jsonb),public.goals_workspace(date) to authenticated;
