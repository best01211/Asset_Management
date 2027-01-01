begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','44444444-0000-4000-8000-000000000001',true);
do $$
declare
 owner_id uuid := auth.uid();
 bank uuid; other uuid; expense uuid; category uuid;
 check_a uuid; check_b uuid; credit uuid;
 result jsonb; draft uuid; ver integer; tx uuid; card uuid; ws jsonb; failed text;
begin
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Card test bank','asset') returning id into bank;
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Card test other','asset') returning id into other;
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Card test expense','expense') returning id into expense;
 insert into public.categories(user_id,name,expense_account_id) values(owner_id,'Card test category',expense) returning id into category;

 -- One account carries two check cards.
 check_a := public.save_payment_card(jsonb_build_object('name','Check A','kind','check','account_id',bank));
 check_b := public.save_payment_card(jsonb_build_object('name','Check B','kind','check','account_id',bank));
 -- A credit card gets its own liability account with the same id.
 credit := public.save_payment_card(jsonb_build_object('name','Credit','kind','credit','settlement_account_id',bank));
 if (select kind from public.financial_accounts where id=credit)<>'liability' then raise exception 'CREDIT_ACCOUNT'; end if;

 -- The chosen check card follows the draft through an edit and approval.
 result := public.create_manual_pending_expense('Card shop',1000,now(),'debit_card',bank,category,gen_random_uuid(),check_b);
 draft := (result->>'pending_transaction_id')::uuid;
 select version,card_id into ver,card from public.pending_transactions where id=draft;
 if card<>check_b then raise exception 'MANUAL_CARD'; end if;
 perform public.edit_pending_expense(draft,ver,'Card shop','1000',now(),'debit_card',bank,category,check_a);
 select version,card_id into ver,card from public.pending_transactions where id=draft;
 if card<>check_a then raise exception 'EDIT_CARD'; end if;
 result := public.approve_pending_expense(draft,ver,gen_random_uuid());
 tx := (result->>'transaction_id')::uuid;
 if (select card_id from public.transaction_cards where transaction_id=tx)<>check_a then raise exception 'CONFIRMED_CARD'; end if;

 -- The card of a confirmed purchase can move between cards of the same account only.
 perform public.set_transaction_card(tx,check_b);
 if (select card_id from public.transaction_cards where transaction_id=tx)<>check_b then raise exception 'MOVE_CARD'; end if;
 begin perform public.set_transaction_card(tx,credit); exception when others then failed:=sqlerrm; end;
 if failed is distinct from 'CARD_ACCOUNT_MISMATCH' then raise exception 'MOVE_TO_OTHER_ACCOUNT %',failed; end if;

 -- A card that does not pay from the account is refused.
 failed := null;
 begin perform public.create_manual_pending_expense('x',1,now(),'debit_card',other,category,gen_random_uuid(),check_a);
 exception when others then failed:=sqlerrm; end;
 if failed is distinct from 'CARD_ACCOUNT_MISMATCH' then raise exception 'WRONG_ACCOUNT %',failed; end if;

 -- A credit draft gets its card without naming it.
 draft := public.create_pending_expense('Credit shop',2000,now(),'credit_card',credit,category);
 if (select card_id from public.pending_transactions where id=draft)<>credit then raise exception 'CREDIT_AUTO'; end if;

 -- Changing the account of a draft clears a check card that no longer fits.
 result := public.create_manual_pending_expense('Move shop',3000,now(),'debit_card',bank,category,gen_random_uuid(),check_a);
 draft := (result->>'pending_transaction_id')::uuid;
 select version into ver from public.pending_transactions where id=draft;
 perform public.edit_pending_expense(draft,ver,'Move shop','3000',now(),'debit_card',other,category);
 if (select card_id from public.pending_transactions where id=draft) is not null then raise exception 'STALE_CARD'; end if;

 -- Benefit workspace lists check cards and their purchases.
 ws := public.card_benefit_workspace(date_trunc('month',now() at time zone 'Asia/Seoul')::date);
 if (select count(*) from jsonb_array_elements(ws->'cards'))<>3 then raise exception 'WS_CARDS %',ws->'cards'; end if;
 if not exists(select from jsonb_array_elements(ws->'lines') l where l->>'card_id'=check_b::text and l->>'tx'=tx::text) then
  raise exception 'WS_LINES'; end if;

 -- A check card already used for purchases keeps its account.
 failed := null;
 begin perform public.save_payment_card(jsonb_build_object('id',check_b,'name','Check B','kind','check','account_id',other));
 exception when others then failed:=sqlerrm; end;
 if failed is distinct from 'CARD_IN_USE' then raise exception 'IN_USE %',failed; end if;

 perform set_config('request.jwt.claim.sub','44444444-0000-4000-8000-000000000002',true);
 if exists(select from public.payment_cards) or exists(select from public.transaction_cards) then raise exception 'ISOLATION'; end if;
end $$;
rollback;
