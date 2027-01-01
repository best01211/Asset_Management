begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','61616161-0000-4000-8000-000000000001',true);
create function pg_temp.expect(p_ok boolean,p_what text) returns void language plpgsql as $$
begin if p_ok is not true then raise exception 'FAILED: %',p_what; end if; end;
$$;
create function pg_temp.bank(p_event text,p_account uuid,p_direction text,p_amount bigint,p_at timestamptz,p_party text) returns uuid language sql as $$
 select (public.ingest_bank_movement(p_event,'com.kbankwith.smartbank',p_at,p_account,p_direction,p_amount,p_at,p_party)->>'bank_movement_id')::uuid;
$$;
do $$
declare
 kbank uuid:=public.create_krw_payment_account('K뱅크 생활통장','asset');
 other uuid:=public.create_krw_payment_account('다른 통장','asset');
 cat uuid:=public.create_krw_expense_category('대중교통 시험');
 card uuid; elsewhere uuid; m uuid; twin uuid; inn uuid; r jsonb; tx uuid; plain uuid; b record; line jsonb;
begin
 card:=public.save_payment_card(jsonb_build_object('name','ONE(K-패스) 체크 (K뱅크)','kind','check','account_id',kbank));
 elsewhere:=public.save_payment_card(jsonb_build_object('name','다른 체크 (다른)','kind','check','account_id',other));
 perform public.record_account_opening_balance(kbank,'200000','2026-12-01T00:00:00+09');
 perform public.record_account_opening_balance(other,'200000','2026-12-01T00:00:00+09');

 -- 1. The monthly fare withdrawal, paid with the card. Another one just like it stays on its own.
 m:=pg_temp.bank('61:1',kbank,'out',31850,'2026-12-15T09:44:31+09','후불교통대금');
 twin:=pg_temp.bank('61:2',kbank,'out',31850,'2026-12-15T09:44:40+09','후불교통대금');
 begin
  perform public.resolve_bank_movement(m,1,'expense',cat,null,elsewhere);
  raise exception 'card of another account accepted';
 exception when invalid_parameter_value then if sqlerrm<>'CARD_ACCOUNT_MISMATCH' then raise; end if; end;
 begin
  perform public.resolve_bank_movement(m,1,'dismiss',null,null,card);
  raise exception 'card without an expense accepted';
 exception when invalid_parameter_value then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
 r:=public.resolve_bank_movement(m,1,'expense',cat,null,card);
 tx:=(r->>'transaction_id')::uuid;
 perform pg_temp.expect(r->>'resolution'='expense' and tx is not null,'result');
 perform pg_temp.expect((select t.kind='purchase_debit' and t.amount_minor=31850 from public.transactions t where t.id=tx),'a check card purchase');
 perform pg_temp.expect((select k.card_id=card from public.transaction_cards k where k.transaction_id=tx),'names the card');
 select * into b from public.bank_movements where id=m;
 perform pg_temp.expect(b.status='confirmed' and b.resolution='expense' and b.transaction_id=tx and b.purchase_pending_id is not null,'joined');
 perform pg_temp.expect((select status='pending_review' and purchase_pending_id is null from public.bank_movements where id=twin),'the twin waits');
 perform pg_temp.expect((select count(*) from public.transactions where merchant='후불교통대금')=1,'recorded once');
 set constraints all immediate; set constraints all deferred;

 -- 2. Correcting it gives the withdrawal back to review.
 perform public.reverse_confirmed_purchase(tx,'시험');
 set constraints all immediate; set constraints all deferred;
 perform pg_temp.expect((select status='pending_review' and transaction_id is null from public.bank_movements where id=m),'back to review');

 -- 3. Without a card, as before; the card can be given and taken away later without touching the ledger.
 r:=public.resolve_bank_movement(m,(select version from public.bank_movements where id=m),'expense',cat);
 plain:=(r->>'transaction_id')::uuid;
 perform pg_temp.expect((select kind='purchase_cash' from public.transactions where id=plain)
  and not exists(select from public.transaction_cards where transaction_id=plain),'no card');
 line:=public.card_benefit_workspace('2026-12-01')->'lines';
 perform pg_temp.expect(not exists(select from jsonb_array_elements(line) l where l->>'tx'=plain::text),'not counted without a card');
 begin
  perform public.set_transaction_card(plain,elsewhere);
  raise exception 'card of another account attached';
 exception when invalid_parameter_value then if sqlerrm<>'CARD_ACCOUNT_MISMATCH' then raise; end if; end;
 perform public.set_transaction_card(plain,card);
 line:=public.card_benefit_workspace('2026-12-01')->'lines';
 perform pg_temp.expect((select count(*)=1 and bool_and(l->>'amount'='31850' and l->>'card_id'=card::text)
  from jsonb_array_elements(line) l where l->>'tx'=plain::text),'counted for the card');
 perform pg_temp.expect((select sum(case side when 'debit' then amount_minor else -amount_minor end)=0 and count(*)=2
  from public.ledger_entries where transaction_id=plain),'entries unchanged');
 perform public.set_transaction_card(plain,null);
 perform pg_temp.expect(not exists(select from public.transaction_cards where transaction_id=plain),'card taken away');

 -- 4. A withdrawal wrongly paired as a transfer leaves its partner to be decided on its own.
 m:=pg_temp.bank('61:3',kbank,'out',20000,'2026-12-20T10:00:00+09','후불교통대금');
 inn:=pg_temp.bank('61:4',other,'in',20000,'2026-12-20T10:01:00+09','입금');
 perform pg_temp.expect((select pair_id=inn from public.bank_movements where id=m),'paired');
 r:=public.resolve_bank_movement(m,(select version from public.bank_movements where id=m),'expense',cat,null,card);
 perform pg_temp.expect((select status='confirmed' and pair_id is null from public.bank_movements where id=m)
  and (select status='pending_review' and pair_id is null from public.bank_movements where id=inn),'partner freed');

 -- 5. Someone else's card or withdrawal.
 perform set_config('request.jwt.claim.sub','61616161-0000-4000-8000-000000000002',true);
 begin
  perform public.set_transaction_card(plain,card);
  raise exception 'other user attached a card';
 exception when no_data_found then null; end;
 begin
  perform public.resolve_bank_movement(twin,1,'expense',cat,null,card);
  raise exception 'other user decided';
 exception when no_data_found then null; end;
 perform set_config('request.jwt.claim.sub','61616161-0000-4000-8000-000000000001',true);
end $$;
set constraints all immediate;
rollback;
