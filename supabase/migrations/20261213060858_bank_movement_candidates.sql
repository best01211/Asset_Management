-- Deposits and withdrawals read from bank app notifications.
-- The phone reads the amount, time, direction and other party from a bank app the user linked to one of their
-- accounts. Nothing is posted until the user decides what each movement was: a transfer between their own
-- accounts, an expense, or income. A withdrawal and a deposit of the same amount between two of the user's
-- accounts within ten minutes are paired as one transfer, also when the money went through a middle service.
create table public.bank_movements (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 notification_event_id uuid not null,
 account_id uuid not null,
 direction text not null check (direction in ('in','out')),
 amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
 occurred_at timestamptz not null,
 counterparty text check (counterparty is null or length(counterparty) between 1 and 100),
 pair_id uuid,
 status text not null default 'pending_review' check (status in ('pending_review','confirmed','dismissed')),
 resolution text check (resolution in ('transfer','expense','income')),
 transaction_id uuid,
 version integer not null default 1 check (version>0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique (user_id,id),
 unique (user_id,notification_event_id),
 foreign key (user_id,notification_event_id) references public.notification_events(user_id,id),
 foreign key (user_id,account_id) references public.financial_accounts(user_id,id),
 foreign key (user_id,pair_id) references public.bank_movements(user_id,id),
 foreign key (user_id,transaction_id) references public.transactions(user_id,id),
 check (pair_id is null or pair_id<>id),
 check ((status='confirmed') = (resolution is not null and transaction_id is not null)),
 check (status='pending_review' or pair_id is null or resolution='transfer')
);
create index bank_movements_review_idx on public.bank_movements(user_id,status,occurred_at desc);
alter table public.bank_movements enable row level security;
-- Like the rest of the financial history, rows change only through the functions below.
create policy owner_read on public.bank_movements for select to authenticated using ((select auth.uid())=user_id);

create function public.ingest_bank_movement(
 p_device_event_id text,p_source_package text,p_received_at timestamptz,p_account_id uuid,
 p_direction text,p_amount_minor bigint,p_occurred_at timestamptz,p_counterparty text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 event_row public.notification_events%rowtype;
 movement public.bank_movements%rowtype;
 party text := nullif(left(trim(p_counterparty),100),'');
 partner uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if coalesce(length(p_device_event_id),0) not between 1 and 200 or trim(p_device_event_id)=''
  or p_source_package is null or length(p_source_package)>200
  or p_source_package !~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
  or p_received_at is null or not isfinite(p_received_at)
  or p_account_id is null or p_direction is null or p_direction not in ('in','out')
  or p_amount_minor is null or p_amount_minor not between 1 and 9007199254740991
  or p_occurred_at is null or not isfinite(p_occurred_at) then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform 1 from public.financial_accounts a
 where a.user_id=uid and a.id=p_account_id and a.kind='asset' and a.currency='KRW' and a.active;
 if not found then raise exception 'BANK_ACCOUNT_INVALID' using errcode='22023'; end if;

 -- Pairing reads the user's other movements, so their movements are taken one at a time.
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));

 -- The source package and first receipt time describe the same OS event on every retry.
 insert into public.notification_events(user_id,device_event_id,source_package,received_at)
 values(uid,p_device_event_id,p_source_package,p_received_at)
 on conflict (user_id,device_event_id) do nothing;
 select * into strict event_row from public.notification_events
 where user_id=uid and device_event_id=p_device_event_id for no key update;
 if event_row.source_package<>p_source_package or event_row.received_at<>p_received_at
  or exists (select 1 from public.pending_transactions p where p.user_id=uid and p.notification_event_id=event_row.id) then
  raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
 end if;

 select * into movement from public.bank_movements where user_id=uid and notification_event_id=event_row.id;
 if found then
  if movement.account_id<>p_account_id or movement.direction<>p_direction or movement.amount_minor<>p_amount_minor
   or movement.occurred_at<>p_occurred_at or movement.counterparty is distinct from party then
   raise exception 'NOTIFICATION_EVENT_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
   'bank_movement_id',movement.id,'pair_id',movement.pair_id,'replayed',true);
 end if;

 insert into public.bank_movements(user_id,notification_event_id,account_id,direction,amount_minor,occurred_at,counterparty)
 values(uid,event_row.id,p_account_id,p_direction,p_amount_minor,p_occurred_at,party)
 returning * into movement;
 update public.notification_events set parse_error_code=null where user_id=uid and id=event_row.id;

 -- The closest opposite movement of the same amount on another of the user's accounts.
 select m.id into partner from public.bank_movements m
 where m.user_id=uid and m.status='pending_review' and m.pair_id is null and m.id<>movement.id
  and m.direction<>p_direction and m.account_id<>p_account_id and m.amount_minor=p_amount_minor
  and m.occurred_at between p_occurred_at - interval '10 minutes' and p_occurred_at + interval '10 minutes'
 order by abs(extract(epoch from m.occurred_at - p_occurred_at)),m.created_at
 limit 1;
 if partner is not null then
  update public.bank_movements set pair_id=case when id=movement.id then partner else movement.id end,updated_at=now()
  where user_id=uid and id in (movement.id,partner);
 end if;
 return jsonb_build_object('event_id',event_row.id,'status','movement_ready',
  'bank_movement_id',movement.id,'pair_id',partner,'replayed',false);
end;
$$;

-- Movements waiting for the user's decision. A withdrawal that matches a card purchase on the same account
-- (a debit card payment the card app already reported) names that purchase, so it is not recorded twice.
create function public.list_bank_movements(p_limit integer default 100) returns table (
 id uuid,account_id uuid,account_name text,direction text,amount_minor bigint,occurred_at timestamptz,
 counterparty text,pair_id uuid,version integer,card_purchase_id uuid)
language sql stable set search_path = '' as $$
 select m.id,m.account_id,a.name,m.direction,m.amount_minor,m.occurred_at,m.counterparty,m.pair_id,m.version,
  (select p.id from public.pending_transactions p
   where m.direction='out' and m.pair_id is null and p.user_id=m.user_id and p.payment_account_id=m.account_id
    and p.amount_minor=m.amount_minor and p.status<>'dismissed'
    and p.occurred_at between m.occurred_at - interval '10 minutes' and m.occurred_at + interval '10 minutes'
   order by abs(extract(epoch from p.occurred_at - m.occurred_at)) limit 1)
 from public.bank_movements m
 join public.financial_accounts a on a.user_id=m.user_id and a.id=m.account_id
 where m.user_id=(select auth.uid()) and m.status='pending_review'
 order by m.occurred_at desc,m.id
 limit least(greatest(coalesce(p_limit,100),1),200);
$$;

-- Records a movement as the user decided, through the same functions the app uses for each kind, and closes it.
-- transfer: a pair becomes one transfer between its two accounts; an unpaired movement needs the other account.
-- expense: a withdrawal becomes a confirmed expense from its account. income: a deposit becomes income.
-- dismiss: nothing is posted. The movement id is each function's request id, so a retry posts nothing twice.
create function public.resolve_bank_movement(
 p_id uuid,p_expected_version integer,p_action text,p_category_id uuid default null,p_other_account_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 m public.bank_movements%rowtype;
 partner public.bank_movements%rowtype;
 source uuid;
 target uuid;
 at timestamptz;
 request uuid;
 result jsonb;
 txid uuid;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_id is null or p_expected_version is null or p_action is null
  or p_action not in ('transfer','expense','income','dismiss') then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));
 select * into m from public.bank_movements where user_id=uid and id=p_id for update;
 if not found then raise exception 'BANK_MOVEMENT_NOT_FOUND' using errcode='P0002'; end if;
 if m.status<>'pending_review' or m.version<>p_expected_version then
  raise exception 'STALE_OR_NOT_REVIEWABLE' using errcode='P0001';
 end if;
 if m.pair_id is not null then
  select * into strict partner from public.bank_movements where user_id=uid and id=m.pair_id for update;
 end if;

 if p_action='transfer' then
  if p_category_id is not null or (partner.id is null)=(p_other_account_id is null) then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  if partner.id is not null then
   source := case m.direction when 'out' then m.account_id else partner.account_id end;
   target := case m.direction when 'out' then partner.account_id else m.account_id end;
   at := least(m.occurred_at,partner.occurred_at);
   request := case m.direction when 'out' then m.id else partner.id end;
  else
   source := case m.direction when 'out' then m.account_id else p_other_account_id end;
   target := case m.direction when 'out' then p_other_account_id else m.account_id end;
   at := m.occurred_at;
   request := m.id;
  end if;
  result := public.post_account_movement('own_transfer',m.amount_minor::text,least(at,statement_timestamp()),
   request,source,target,null);
 elsif p_action in ('expense','income') then
  if p_category_id is null or p_other_account_id is not null
   or m.direction<>(case p_action when 'expense' then 'out' else 'in' end) then
   raise exception 'INVALID_INPUT' using errcode='22023';
  end if;
  if p_action='expense' then
   result := public.create_manual_pending_expense(coalesce(m.counterparty,'계좌 출금'),m.amount_minor,m.occurred_at,
    'cash',m.account_id,p_category_id,m.id,null);
   result := public.approve_pending_expense((result->>'pending_transaction_id')::uuid,1,m.id);
  else
   result := public.record_income(jsonb_build_object('request_id',m.id,'category_id',p_category_id,
    'account_id',m.account_id,'amount_minor',m.amount_minor::text,
    'received_at',least(m.occurred_at,statement_timestamp()),'payer',coalesce(m.counterparty,''),'memo',''));
  end if;
 elsif p_category_id is not null or p_other_account_id is not null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 txid := (result->>'transaction_id')::uuid;

 -- Deciding one side of a pair as anything but a transfer leaves the other side to be decided on its own.
 if partner.id is not null and p_action<>'transfer' then
  update public.bank_movements set pair_id=null,version=version+1,updated_at=now() where user_id=uid and id=partner.id;
 end if;
 update public.bank_movements
 set status=case when p_action='dismiss' then 'dismissed' else 'confirmed' end,
     resolution=case when p_action='dismiss' then null else p_action end,
     transaction_id=txid,
     pair_id=case when p_action='transfer' then pair_id end,
     version=version+1,updated_at=now()
 where user_id=uid and (id=m.id or (p_action='transfer' and id=partner.id));
 return jsonb_build_object('status',case when p_action='dismiss' then 'dismissed' else 'confirmed' end,
  'resolution',nullif(p_action,'dismiss'),'transaction_id',txid);
end;
$$;

-- An event that became a bank movement is handled, so it leaves the recovery list.
create or replace function public.list_notification_recovery(
 p_before_received_at timestamptz default null,p_before_id uuid default null,p_limit integer default 50
) returns table (event_id uuid,device_event_id text,source_package text,received_at timestamptz,
 status text,error_code text)
language plpgsql stable set search_path = '' as $$
declare uid uuid := auth.uid();
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if (p_before_received_at is null) <> (p_before_id is null)
  or p_limit is null or p_limit not between 1 and 101 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 return query
 select e.id,e.device_event_id,e.source_package,e.received_at,
  case when e.parse_error_code is null then 'received' else 'parse_failed' end,
  e.parse_error_code
 from public.notification_events e
 where e.user_id=uid
  and (p_before_id is null or (e.received_at,e.id)<(p_before_received_at,p_before_id))
  and not exists (
   select 1 from public.pending_transactions p where p.user_id=uid and p.notification_event_id=e.id)
  and not exists (
   select 1 from public.bank_movements b where b.user_id=uid and b.notification_event_id=e.id)
 order by e.received_at desc,e.id desc
 limit p_limit;
end;
$$;

revoke all on function public.ingest_bank_movement(text,text,timestamptz,uuid,text,bigint,timestamptz,text) from public,anon;
revoke all on function public.list_bank_movements(integer) from public,anon;
revoke all on function public.resolve_bank_movement(uuid,integer,text,uuid,uuid) from public,anon;
grant execute on function public.ingest_bank_movement(text,text,timestamptz,uuid,text,bigint,timestamptz,text) to authenticated;
grant execute on function public.list_bank_movements(integer) to authenticated;
grant execute on function public.resolve_bank_movement(uuid,integer,text,uuid,uuid) to authenticated;
