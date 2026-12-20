-- A confirmed purchase, transfer between the user's own accounts or card bill payment whose date and time were
-- wrong can be moved to the right time. The ledger stays immutable: in one step the original is corrected the
-- usual way (a correction on its date undoes it) and the same transaction is recorded again at the new time, with
-- the same amount, accounts, card, categories and splits, merchant, memo, tags, target and installment plan.
-- Each move is kept with its reason, the time it replaced and how many times the transaction was moved.
-- A request key makes a repeated request return the first move instead of moving again.

create table public.transaction_retimings (
 user_id uuid not null,
 original_transaction_id uuid not null,
 reversal_transaction_id uuid not null,
 replacement_transaction_id uuid not null,
 idempotency_key uuid not null,
 previous_occurred_at timestamptz not null,
 occurred_at timestamptz not null,
 reason text not null check (length(reason) between 1 and 200),
 -- 1 for the first move of a transaction, then one more each time its replacement is moved again.
 revision integer not null check (revision>0),
 -- The draft of the purchase as it was first recorded, which keeps its receipt files. Null for transfers.
 receipt_pending_id uuid,
 created_at timestamptz not null default now(),
 primary key(user_id,original_transaction_id),
 constraint transaction_retimings_key unique(user_id,idempotency_key),
 constraint transaction_retimings_reversal unique(user_id,reversal_transaction_id),
 constraint transaction_retimings_replacement unique(user_id,replacement_transaction_id),
 check (previous_occurred_at<>occurred_at),
 check (original_transaction_id<>replacement_transaction_id),
 constraint transaction_retimings_original_fkey foreign key(user_id,original_transaction_id)
  references public.transactions(user_id,id),
 constraint transaction_retimings_reversal_fkey foreign key(user_id,reversal_transaction_id)
  references public.transactions(user_id,id),
 constraint transaction_retimings_replacement_fkey foreign key(user_id,replacement_transaction_id)
  references public.transactions(user_id,id),
 constraint transaction_retimings_receipt_pending_fkey foreign key(user_id,receipt_pending_id)
  references public.pending_transactions(user_id,id)
);
alter table public.transaction_retimings enable row level security;
revoke all on public.transaction_retimings from public,anon,authenticated;
grant select on public.transaction_retimings to authenticated;
create policy transaction_retimings_owner on public.transaction_retimings for select to authenticated
 using (user_id=(select auth.uid()));
create trigger transaction_retiming_immutable before update or delete on public.transaction_retimings
 for each row execute function public.prevent_purchase_reversal_change();
create trigger transaction_retiming_no_truncate before truncate on public.transaction_retimings
 for each statement execute function public.prevent_purchase_reversal_change();

-- Moves a confirmed KRW purchase, own transfer or card payment to p_occurred_at. Returns the new transaction, the
-- correction of the original and the revision. The same request key with the same transaction, time and reason
-- returns the first result.
create function public.retime_transaction(
 p_transaction_id uuid,p_occurred_at timestamptz,p_reason text,p_idempotency_key uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 uid uuid := auth.uid();
 reason_text text := btrim(p_reason);
 original record;
 prior public.transaction_retimings%rowtype;
 draft public.pending_transactions%rowtype;
 movement record;
 receipt_draft uuid;
 card uuid;
 new_draft uuid;
 txid uuid;
 reversal uuid;
 next_revision integer := 1;
 split_count integer;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_transaction_id is null or p_occurred_at is null or not isfinite(p_occurred_at)
  or p_occurred_at>statement_timestamp() or p_idempotency_key is null
  or reason_text is null or length(reason_text) not between 1 and 200 then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 -- Moves, transfer corrections and bank movements of one user run one at a time.
 perform pg_advisory_xact_lock(hashtextextended('bank_movement:' || uid::text,0));

 select * into prior from public.transaction_retimings r where r.user_id=uid and r.idempotency_key=p_idempotency_key;
 if found then
  if prior.original_transaction_id<>p_transaction_id or prior.occurred_at<>p_occurred_at or prior.reason<>reason_text then
   raise exception 'IDEMPOTENCY_KEY_REUSED' using errcode='23505';
  end if;
  return jsonb_build_object('transaction_id',prior.replacement_transaction_id,'reversal_id',prior.reversal_transaction_id,
   'revision',prior.revision,'replayed',true);
 end if;

 select t.id,t.kind,t.amount_minor,t.currency,t.occurred_at,t.merchant,t.source_pending_id into original
 from public.transactions t where t.user_id=uid and t.id=p_transaction_id for update;
 if not found then raise exception 'TRANSACTION_NOT_FOUND' using errcode='P0002'; end if;
 if original.currency<>'KRW'
  or original.kind not in ('purchase_credit','purchase_debit','purchase_cash','own_transfer','card_payment') then
  raise exception 'TRANSACTION_NOT_RETIMABLE' using errcode='22023';
 end if;
 if exists (select 1 from public.transaction_retimings r where r.user_id=uid and r.original_transaction_id=p_transaction_id)
  or exists (select 1 from public.purchase_reversals r where r.user_id=uid and r.original_purchase_id=p_transaction_id)
  or exists (select 1 from public.transfer_reversals r where r.user_id=uid and r.original_transfer_id=p_transaction_id) then
  raise exception 'TRANSACTION_ALREADY_REVERSED' using errcode='23505';
 end if;
 if p_occurred_at=original.occurred_at then raise exception 'SAME_OCCURRED_AT' using errcode='22023'; end if;

 select * into prior from public.transaction_retimings r where r.user_id=uid and r.replacement_transaction_id=p_transaction_id;
 if found then next_revision := prior.revision+1; receipt_draft := prior.receipt_pending_id; end if;

 if original.kind in ('purchase_credit','purchase_debit','purchase_cash') then
  if exists (select 1 from public.account_movements m where m.user_id=uid and m.original_purchase_id=p_transaction_id) then
   raise exception 'PURCHASE_HAS_REFUNDS' using errcode='23514';
  end if;
  select * into strict draft from public.pending_transactions p where p.user_id=uid and p.id=original.source_pending_id;
  receipt_draft := coalesce(receipt_draft,draft.id);
  select c.card_id into card from public.transaction_cards c where c.user_id=uid and c.transaction_id=p_transaction_id;

  -- The purchase is drafted again at the new time and confirmed the usual way, so it is checked and posted
  -- exactly like the original.
  insert into public.pending_transactions(user_id,merchant,amount_minor,currency,occurred_at,payment_method,
   payment_account_id,category_id,card_id)
  values(uid,original.merchant,original.amount_minor,original.currency,p_occurred_at,
   draft.payment_method,draft.payment_account_id,draft.category_id,null)
  returning id into new_draft;
  select count(distinct s.category_id) into split_count from public.transaction_splits s
  where s.user_id=uid and s.transaction_id=p_transaction_id;
  if split_count>1 or exists (select 1 from public.transaction_splits s
   where s.user_id=uid and s.transaction_id=p_transaction_id and s.category_id<>draft.category_id) then
   insert into public.pending_purchase_splits(user_id,pending_id,category_id,amount_minor)
   select uid,new_draft,s.category_id,sum(s.amount_minor)::bigint from public.transaction_splits s
   where s.user_id=uid and s.transaction_id=p_transaction_id group by s.category_id;
  end if;
  insert into public.purchase_receipts(user_id,pending_id,details)
  select uid,new_draft,r.details from public.purchase_receipts r where r.user_id=uid and r.pending_id=draft.id;
  txid := (public.approve_pending_expense(new_draft,1,p_idempotency_key)->>'transaction_id')::uuid;

  -- The card stays the one the purchase shows now.
  delete from public.transaction_cards where user_id=uid and transaction_id=txid;
  insert into public.transaction_cards(user_id,transaction_id,card_id)
  select uid,txid,c.card_id from public.transaction_cards c where c.user_id=uid and c.transaction_id=p_transaction_id;
  insert into public.card_overseas_purchases(user_id,transaction_id)
  select uid,txid from public.card_overseas_purchases o where o.user_id=uid and o.transaction_id=p_transaction_id;
  insert into public.card_installment_plans(user_id,purchase_id,first_month,payment_count,principal_minor,fee_minor,refunds_at_save_minor)
  select uid,txid,p.first_month,p.payment_count,p.principal_minor,p.fee_minor,p.refunds_at_save_minor
  from public.card_installment_plans p where p.user_id=uid and p.purchase_id=p_transaction_id;
  -- A recurring payment the purchase was linked to follows it, unless the new purchase was linked on its own.
  update public.recurring_transaction_links l set transaction_id=txid
  where l.user_id=uid and l.transaction_id=p_transaction_id
   and not exists (select 1 from public.recurring_transaction_links n where n.user_id=uid and n.transaction_id=txid);

  reversal := (public.reverse_confirmed_purchase(p_transaction_id,reason_text)->>'transaction_id')::uuid;
 else
  receipt_draft := null;
  select m.debit_account_id,m.credit_account_id into strict movement from public.account_movements m
  where m.user_id=uid and m.transaction_id=p_transaction_id;
  txid := (public.post_account_movement(original.kind,original.amount_minor::text,p_occurred_at,p_idempotency_key,
   movement.credit_account_id,movement.debit_account_id,null)->>'transaction_id')::uuid;
 end if;

 -- Bank notifications that recorded the original now record the new transaction, so they do not go back to review.
 update public.bank_movements set transaction_id=txid,version=version+1,updated_at=now()
 where user_id=uid and transaction_id=p_transaction_id;
 if original.kind in ('own_transfer','card_payment') then
  reversal := (public.reverse_own_transfer(p_transaction_id,reason_text)->>'transaction_id')::uuid;
 end if;

 insert into public.transaction_annotations(user_id,transaction_id,memo,tags,version)
 select uid,txid,a.memo,a.tags,1 from public.transaction_annotations a where a.user_id=uid and a.transaction_id=p_transaction_id;
 insert into public.transaction_merchant_overrides(user_id,transaction_id,merchant)
 select uid,txid,o.merchant from public.transaction_merchant_overrides o where o.user_id=uid and o.transaction_id=p_transaction_id;
 insert into public.transaction_category_overrides(user_id,transaction_id,source_category_id,category_id)
 select uid,txid,o.source_category_id,o.category_id from public.transaction_category_overrides o
 where o.user_id=uid and o.transaction_id=p_transaction_id;
 insert into public.transaction_targets(user_id,transaction_id,target_id)
 select uid,txid,o.target_id from public.transaction_targets o where o.user_id=uid and o.transaction_id=p_transaction_id
 on conflict(user_id,transaction_id) do update set target_id=excluded.target_id,updated_at=now();

 insert into public.transaction_retimings(user_id,original_transaction_id,reversal_transaction_id,replacement_transaction_id,
  idempotency_key,previous_occurred_at,occurred_at,reason,revision,receipt_pending_id)
 values(uid,p_transaction_id,reversal,txid,p_idempotency_key,original.occurred_at,p_occurred_at,reason_text,next_revision,receipt_draft);
 insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
 values(uid,'transaction',p_transaction_id,'transaction_retimed',jsonb_build_object('replacement_id',txid,'reversal_id',reversal,
   'previous_occurred_at',original.occurred_at,'occurred_at',p_occurred_at,'reason',reason_text,'revision',next_revision)),
  (uid,'transaction',txid,'transaction_retimed',jsonb_build_object('original_id',p_transaction_id,'reversal_id',reversal,
   'previous_occurred_at',original.occurred_at,'occurred_at',p_occurred_at,'reason',reason_text,'revision',next_revision));
 return jsonb_build_object('transaction_id',txid,'reversal_id',reversal,'revision',next_revision,'replayed',false);
end;
$$;
revoke all on function public.retime_transaction(uuid,timestamptz,text,uuid) from public,anon;
grant execute on function public.retime_transaction(uuid,timestamptz,text,uuid) to authenticated;

-- Every earlier time of a transaction that was moved, newest first: the moves that led to it.
create function public.list_transaction_retimings(p_transaction_id uuid) returns table (
 revision integer,previous_occurred_at timestamptz,occurred_at timestamptz,reason text,created_at timestamptz,
 original_transaction_id uuid)
language sql stable set search_path = '' as $$
 with recursive chain as (
  select r.* from public.transaction_retimings r
  where r.user_id=(select auth.uid()) and r.replacement_transaction_id=p_transaction_id
  union all
  select r.* from public.transaction_retimings r join chain c
   on r.user_id=c.user_id and r.replacement_transaction_id=c.original_transaction_id
 )
 select c.revision,c.previous_occurred_at,c.occurred_at,c.reason,c.created_at,c.original_transaction_id
 from chain c order by c.revision desc;
$$;
revoke all on function public.list_transaction_retimings(uuid) from public,anon;
grant execute on function public.list_transaction_retimings(uuid) to authenticated;
