alter table public.card_statements
 add column stage text not null default 'confirmed' check(stage in ('estimate','review','confirmed')),
 add column corrected boolean not null default false,
 add column revision integer not null default 1,
 add column period_start date, add column period_end date,
 add column bank_id uuid, add column items jsonb not null default '[]',
 add column reported_minor bigint check(reported_minor>=0),
 add column file_hash text,
 add foreign key(user_id,bank_id) references public.financial_accounts(user_id,id),
 add check (period_end >= period_start),
 add check (stage='confirmed' or billed_minor=0);
create unique index statement_file_once on public.card_statements(user_id,file_hash) where file_hash is not null;

create function public.save_statement_review(p jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare
 u uuid:=auth.uid(); card uuid:=(p->>'card_id')::uuid; bank uuid:=nullif(p->>'bank_id','')::uuid;
 sid uuid:=(p->>'id')::uuid; m date:=((p->>'month')||'-01')::date;
 old public.card_statements%rowtype; line jsonb; billed bigint:=(p->>'billed')::bigint;
 first_day date:=(p->>'start')::date; last_day date:=(p->>'end')::date; due date:=(p->>'due')::date;
begin
 if u is null or p->>'stage' not in ('estimate','review','confirmed') or billed<0 or
 due<m or due>=m+interval '1 month' or first_day>last_day or
 jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items')>100 or
 length(coalesce(p->>'source','')) not between 1 and 200 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.financial_accounts where user_id=u and id=card and kind='liability' and currency='KRW' for update;
 if not found or (bank is not null and not exists(select from public.financial_accounts where user_id=u and id=bank and kind='asset' and currency='KRW')) then raise exception 'INVALID_ACCOUNT' using errcode='22023'; end if;
 select * into old from public.card_statements where user_id=u and card_id=card and statement_month=m for update;
 if found and (old.id<>sid or old.revision is distinct from (p->>'revision')::integer) then raise exception 'STATEMENT_EXISTS' using errcode='23505'; end if;
 if old.id is null and (p->>'revision')::integer is distinct from 0 then raise exception 'STALE_REVISION' using errcode='22023'; end if;
 if old.stage='confirmed' and p->>'stage'<>'confirmed' then raise exception 'ALREADY_CONFIRMED' using errcode='22023'; end if;
 if exists(select from public.card_statement_payments where user_id=u and statement_id=sid group by statement_id having sum(amount_minor)>billed) then raise exception 'BELOW_PAID' using errcode='22023'; end if;
 for line in select value from jsonb_array_elements(p->'items') loop
  if coalesce(line->>'kind','') not in ('일시불','할부','취소·환불','청구 할인','수수료·기타','이월·조정') or
   coalesce(line->>'amount','') !~ '^-?[0-9]{1,18}$' or coalesce(line->>'original','') !~ '^[0-9]{1,18}$' or
   length(coalesce(line->>'merchant','')) not between 1 and 200 or (line->>'date')::date is null then raise exception 'INVALID_LINE' using errcode='22023'; end if;
  if nullif(line->>'tx','') is not null and not exists(select from public.ledger_entries where user_id=u and transaction_id=(line->>'tx')::uuid and account_id=card) then raise exception 'INVALID_LINK' using errcode='22023'; end if;
 end loop;
 if exists(select from jsonb_array_elements(p->'items') i where nullif(i->>'tx','') is not null group by i->>'tx',i->>'kind',coalesce(i->>'round','') having count(*)>1) then raise exception 'DUPLICATE_LINE' using errcode='22023'; end if;
 if p->>'stage'='confirmed' and exists(select from public.card_statements other cross join lateral jsonb_array_elements(other.items) prev
 join lateral jsonb_array_elements(p->'items') cur on cur->>'tx'=prev->>'tx' and cur->>'kind'=prev->>'kind' and coalesce(cur->>'round','')=coalesce(prev->>'round','')
 where other.user_id=u and other.card_id=card and other.id<>sid and other.stage='confirmed' and nullif(cur->>'tx','') is not null) then raise exception 'DUPLICATE_LINE' using errcode='22023'; end if;
 if old.id is null then
  insert into public.card_statements(user_id,id,card_id,statement_month,due_on,billed_minor,source,stage,bank_id,period_start,period_end,items,reported_minor,file_hash)
  values(u,sid,card,m,due,case when p->>'stage'='confirmed' then billed else 0 end,p->>'source',p->>'stage',bank,first_day,last_day,p->'items',billed,nullif(p->>'hash',''));
 else
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details) values(u,'card_statement',sid,'revision',to_jsonb(old)-'user_id');
  update public.card_statements set corrected=old.stage='confirmed',due_on=due,billed_minor=case when p->>'stage'='confirmed' then billed else 0 end, stage=p->>'stage',source=p->>'source',bank_id=bank,period_start=first_day,period_end=last_day,items=p->'items',reported_minor=billed,file_hash=nullif(p->>'hash',''),revision=revision+1 where user_id=u and id=sid;
 end if;
 if p->>'stage'='confirmed' and exists(select from jsonb_array_elements(p->'items') x where x->>'kind'='청구 할인') then
  update public.card_statements set benefit_minor=(select sum(abs((x->>'amount')::bigint)) from jsonb_array_elements(p->'items') x where x->>'kind'='청구 할인') where user_id=u and id=sid;
 end if;
 return sid;
end $$;

create function public.statement_manual_payment(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.card_statements%rowtype; movement jsonb; result jsonb;
begin
 select * into strict s from public.card_statements where user_id=auth.uid() and id=(p->>'id')::uuid and stage='confirmed' for update;
 if length(btrim(coalesce(p->>'evidence',''))) not between 1 and 200 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if exists(select from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id
 where t.user_id=s.user_id and t.kind='card_payment' and m.debit_account_id=s.card_id and m.credit_account_id=(p->>'bank')::uuid
 and (t.occurred_at at time zone 'Asia/Seoul')::date=((p->>'at')::timestamptz at time zone 'Asia/Seoul')::date
 and t.amount_minor=coalesce(p->>'withdrawn',p->>'amount')::bigint and m.request_id<>(p->>'request')::uuid) then raise exception 'MATCH_EXISTING_PAYMENT' using errcode='22023'; end if;
 movement:=public.post_account_movement('card_payment',coalesce(p->>'withdrawn',p->>'amount'),(p->>'at')::timestamptz,(p->>'request')::uuid,(p->>'bank')::uuid,s.card_id,null);
 result:=public.allocate_card_statement_payment(s.id,(movement->>'transaction_id')::uuid,p->>'amount');
 if not (movement->>'replayed')::boolean then insert into public.audit_logs(user_id,entity_type,entity_id,action,details) values(s.user_id,'card_statement',s.id,'manual_payment',jsonb_build_object('movement',movement,'method',p->>'method','memo',p->>'memo','evidence',p->>'evidence')); end if;
 return result;
end $$;

create function public.statement_workspace(p_month date,p_analysis boolean default false) returns jsonb language sql stable security invoker set search_path='' as $$
with statements as (
 select s.*,a.name card,coalesce((select sum(x.amount_minor) from public.card_statement_payments x where x.user_id=s.user_id and x.statement_id=s.id),0) paid
 from public.card_statements s join public.financial_accounts a on a.id=s.card_id and a.user_id=s.user_id
 where s.user_id=auth.uid() and s.statement_month between (p_month-interval '5 months') and p_month
)
select jsonb_build_object(
 'cycles',(select coalesce(jsonb_agg(to_jsonb(c)),'[]') from (select distinct on (card_id) card_id,to_char(statement_month,'YYYY-MM') as "month",period_start as "start",period_end as "end",due_on as due,bank_id from public.card_statements where user_id=auth.uid() and statement_month<p_month order by card_id,statement_month desc) c),
 'accounts',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'kind',kind)),'[]') from public.financial_accounts where user_id=auth.uid() and currency='KRW' and kind in ('asset','liability')),
 'rows',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'card_id',card_id,'month',to_char(statement_month,'YYYY-MM'),'due',due_on,'start',period_start,'end',period_end,'bank_id',bank_id,'source',source,'billed',coalesce(reported_minor,billed_minor)::text,'stage',stage,'revision',revision,'corrected',corrected,'benefit',benefit_minor::text,'items',items,'hash',file_hash,'paid',paid::text) order by due_on),'[]') from statements where statement_month=p_month),
 'history',case when p_analysis then (select coalesce(jsonb_agg(jsonb_build_object('month',to_char(statement_month,'YYYY-MM'),'card_id',card_id,'billed',billed_minor::text,'paid',paid::text)),'[]') from statements where stage='confirmed') else '[]'::jsonb end,
 'payments',(select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'card_id',m.debit_account_id,'bank',m.credit_account_id,'date',(t.occurred_at at time zone 'Asia/Seoul')::date,'amount',t.amount_minor::text,'links',coalesce((select jsonb_object_agg(x.statement_id::text,x.amount_minor::text) from public.card_statement_payments x where x.user_id=t.user_id and x.payment_id=t.id),'{}'))),'[]')
 from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id where t.user_id=auth.uid() and t.kind='card_payment' and (t.occurred_at between p_month-interval '2 months' and p_month+interval '2 months' or exists(select from public.card_statement_payments x join statements s on s.id=x.statement_id where x.user_id=t.user_id and x.payment_id=t.id and s.statement_month=p_month))),
  'future',case when p_analysis then (select case when bool_or((public.get_card_installment_plan(p.purchase_id)->>'needs_review')::boolean) then null else coalesce(sum(p.principal_minor/p.payment_count + case when n<=mod(p.principal_minor,p.payment_count) then 1 else 0 end),0)::text end
 from public.card_installment_plans p cross join lateral generate_series(1,p.payment_count) n
 where p.user_id=auth.uid() and p.first_month+make_interval(months=>n-1)>p_month
 and not exists(select from public.purchase_reversals r where r.user_id=p.user_id and r.original_purchase_id=p.purchase_id)) end,
 'installments',public.list_card_installments(p_month))
$$;

create function public.statement_sources(p_card uuid,p_start date,p_end date,p_month date) returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('tx',t.id,'date',(t.occurred_at at time zone 'Asia/Seoul')::date,'merchant',t.merchant,'kind',case when t.kind='purchase_refund' then '취소·환불' when i.purchase_id is not null then '할부' else '일시불' end,'amount',case when t.kind='purchase_refund' then (-t.amount_minor)::text else t.amount_minor::text end,'original',coalesce(original.amount_minor,t.amount_minor)::text,'originalTx',refund.original_purchase_id,'outstanding',case when i.first_month is not null then (select coalesce(sum(i.principal_minor/i.payment_count+case when n<=mod(i.principal_minor,i.payment_count) then 1 else 0 end),0)::text from generate_series(1,i.payment_count) n where i.first_month+make_interval(months=>n-1)>p_month) end,'round','') order by t.occurred_at),'[]')
 from public.transactions t join public.ledger_entries e on e.transaction_id=t.id and e.user_id=t.user_id and e.account_id=p_card
 left join public.account_movements refund on refund.user_id=t.user_id and refund.transaction_id=t.id and t.kind='purchase_refund'
 left join public.transactions original on original.user_id=t.user_id and original.id=refund.original_purchase_id
 left join public.card_installment_plans i on i.user_id=t.user_id and i.purchase_id=t.id and i.first_month is not null
 where t.user_id=auth.uid() and t.kind in ('purchase_credit','purchase_refund') and not exists(select from public.purchase_reversals r where r.user_id=t.user_id and r.original_purchase_id=t.id)
 and ( (t.occurred_at at time zone 'Asia/Seoul')::date between p_start and p_end or (p_month>=i.first_month and p_month<i.first_month+make_interval(months=>i.payment_count)))
$$;
revoke all on function public.statement_sources(uuid,date,date,date),public.statement_workspace(date,boolean),public.save_statement_review(jsonb),public.statement_manual_payment(jsonb) from public,anon;
grant execute on function public.statement_sources(uuid,date,date,date),public.statement_workspace(date,boolean),public.save_statement_review(jsonb),public.statement_manual_payment(jsonb) to authenticated;






create or replace function public.list_card_statements(p_month date) returns jsonb
language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',s.id,'card_id',s.card_id,'card',a.name,'due_on',s.due_on,'billed_minor',s.billed_minor::text,
  'benefit_minor',s.benefit_minor::text,'paid_minor',p.paid::text,
  'remaining_minor',(s.billed_minor-p.paid)::text,'source',s.source,'payments',p.payments
 ) order by s.due_on,s.id),'[]'::jsonb)
 from public.card_statements s join public.financial_accounts a on a.user_id=s.user_id and a.id=s.card_id
 cross join lateral (
  select coalesce(sum(x.amount_minor),0) as paid,
   coalesce(jsonb_agg(jsonb_build_object('payment_id',x.payment_id,'amount_minor',x.amount_minor::text) order by x.payment_id),'[]'::jsonb) as payments
  from public.card_statement_payments x where x.user_id=s.user_id and x.statement_id=s.id
 ) p where s.user_id=(select auth.uid()) and s.statement_month=p_month and s.stage='confirmed'
$$;



