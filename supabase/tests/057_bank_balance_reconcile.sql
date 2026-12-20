begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','57575757-0000-4000-8000-000000000001',true);
do $$
declare
 sh uuid:=public.create_krw_payment_account('신한 저축예금','asset');
 card uuid; e2 uuid; e3 uuid; e4 uuid; r jsonb; adj uuid; adj2 uuid; rev uuid; chk record;
 budget_before jsonb; income_before jsonb; request uuid:=gen_random_uuid(); check_id uuid;
begin
 card:=public.save_payment_card(jsonb_build_object('name','내일배움 신용카드 (신한)','kind','credit','settlement_account_id',sh));
 perform public.record_account_opening_balance(sh,'500000','2026-12-01T00:00:00+09');

 -- The bank saw an 18,140 won payment the ledger never got: it matched at 12/14, and differs from 12/15 on.
 perform public.ingest_bank_movement('r:e1','com.shinhan.sbanking','2026-12-14T18:03:20+09',sh,'out',69000,
  '2026-12-14T18:03:00+09','신한카드',431000);
 e2:=(public.ingest_bank_movement('r:e2','com.shinhan.sbanking','2026-12-15T15:08:30+09',sh,'out',323050,
  '2026-12-15T15:08:00+09','신한카드',89810)->>'bank_movement_id')::uuid;
 e3:=(public.ingest_bank_movement('r:e3','com.shinhan.sbanking','2026-12-16T09:00:30+09',sh,'out',10000,
  '2026-12-16T09:00:00+09','신한카드',79810)->>'bank_movement_id')::uuid;

 -- 1. The comparison tells the difference and the notification where it first appeared.
 select * into chk from public.list_bank_balance_checks() where account_id=sh;
 if chk.bank_movement_id<>e3 or chk.difference_minor<>'-18140' or chk.ledger_minor<>'97950' or chk.account_kind<>'asset'
  or chk.waiting_count<>0 or chk.first_difference_at<>'2026-12-15T15:08:00+09' then raise exception 'comparison wrong %',chk; end if;

 budget_before:=public.get_monthly_budget('2026-12-01');
 income_before:=public.income_workspace('2026-12-01');

 -- 2. Only the latest reported balance, and only the difference the user saw, is settled.
 begin perform public.record_bank_balance_adjustment(e2,'-18140',gen_random_uuid()); raise exception 'older balance settled';
 exception when others then if sqlerrm<>'BALANCE_CHECK_STALE' then raise; end if; end;
 begin perform public.record_bank_balance_adjustment(e3,'-18000',gen_random_uuid()); raise exception 'other difference settled';
 exception when others then if sqlerrm<>'BALANCE_CHECK_STALE' then raise; end if; end;
 begin perform public.record_bank_balance_adjustment(e3,'0',gen_random_uuid()); raise exception 'zero accepted';
 exception when others then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;

 -- 3. The difference becomes one balance adjustment, from the account to the shared equity account.
 r:=public.record_bank_balance_adjustment(e3,'-18140',request);
 adj:=(r->>'transaction_id')::uuid;
 if (r->>'replayed')::boolean or r->>'difference_minor'<>'-18140' then raise exception 'adjustment result %',r; end if;
 select t.kind,t.amount_minor,t.occurred_at,m.debit_account_id,m.credit_account_id,d.kind as debit_kind,d.name as debit_name into chk
 from public.transactions t join public.account_movements m on m.user_id=t.user_id and m.transaction_id=t.id
 join public.financial_accounts d on d.user_id=m.user_id and d.id=m.debit_account_id where t.id=adj;
 if chk.kind<>'balance_adjustment' or chk.amount_minor<>18140 or chk.credit_account_id<>sh or chk.debit_kind<>'equity'
  or chk.debit_name<>'잔액 조정 상계' or chk.occurred_at<>'2026-12-16T09:00:59.999999+09' then raise exception 'adjustment wrong %',chk; end if;
 select * into chk from public.list_bank_balance_checks() where account_id=sh;
 if chk.difference_minor<>'0' or chk.first_difference_at is not null then raise exception 'still differs %',chk; end if;

 -- A retry returns the same adjustment.
 r:=public.record_bank_balance_adjustment(e3,'-18140',request);
 if (r->>'transaction_id')::uuid<>adj or not (r->>'replayed')::boolean then raise exception 'replay %',r; end if;
 if (select count(*) from public.transactions where kind='balance_adjustment')<>1 then raise exception 'adjusted twice'; end if;
 -- Nothing left to settle.
 begin perform public.record_bank_balance_adjustment(e3,'-18140',gen_random_uuid()); raise exception 'settled again';
 exception when others then if sqlerrm<>'NO_BALANCE_DIFFERENCE' then raise; end if; end;

 -- 4. It is neither spending nor income: the month's budget and income stay the same.
 if public.get_monthly_budget('2026-12-01')<>budget_before then raise exception 'budget changed'; end if;
 if public.income_workspace('2026-12-01')<>income_before then raise exception 'income changed'; end if;

 -- 5. It is undone like a transfer: the original stays and a correction moves the amount back.
 rev:=(public.reverse_own_transfer(adj,'빠진 거래를 찾음')->>'transaction_id')::uuid;
 if (select merchant||'/'||kind from public.transactions where id=rev)<>'잔액 조정 되돌림/transfer_reversal' then raise exception 'reversal label'; end if;
 if not exists (select 1 from public.transactions where id=adj) then raise exception 'original removed'; end if;
 select * into chk from public.list_bank_balance_checks() where account_id=sh;
 if chk.difference_minor<>'-18140' or chk.first_difference_at<>'2026-12-15T15:08:00+09' then raise exception 'not undone %',chk; end if;
 begin perform public.reverse_own_transfer(adj,'다른 사유'); raise exception 'undone twice';
 exception when others then if sqlerrm<>'TRANSFER_ALREADY_REVERSED' then raise; end if; end;

 -- Settled again, it uses the same equity account; so does an adjustment from a manual balance check.
 adj2:=(public.record_bank_balance_adjustment(e3,'-18140',gen_random_uuid())->>'transaction_id')::uuid;
 if adj2=adj then raise exception 'undone adjustment reused'; end if;
 check_id:=(public.record_account_balance_check(sh,'70000','2026-12-17T00:00:00+09',gen_random_uuid())->>'id')::uuid;
 perform public.approve_balance_adjustment(check_id);
 if (select count(*) from public.financial_accounts where kind='equity' and name='잔액 조정 상계')<>1 then
  raise exception 'equity account per adjustment'; end if;

 -- 6. Nothing is settled while a movement up to then still waits for review.
 e4:=(public.ingest_bank_movement('r:e4','com.shinhan.sbanking','2026-12-18T10:00:30+09',sh,'out',5000,
  '2026-12-18T10:00:00+09','편의점',64810)->>'bank_movement_id')::uuid;
 select * into chk from public.list_bank_balance_checks() where account_id=sh;
 if chk.bank_movement_id<>e4 or chk.waiting_count<>1 then raise exception 'waiting not shown %',chk; end if;
 begin perform public.record_bank_balance_adjustment(e4,chk.difference_minor,gen_random_uuid()); raise exception 'settled while waiting';
 exception when others then if sqlerrm<>'BANK_MOVEMENTS_WAITING' then raise; end if; end;

 -- Another user sees and settles nothing.
 perform set_config('request.jwt.claim.sub','57575757-0000-4000-8000-000000000002',true);
 if exists (select 1 from public.list_bank_balance_checks()) then raise exception 'another user reads balances'; end if;
 begin perform public.record_bank_balance_adjustment(e3,'-18140',gen_random_uuid()); raise exception 'another user settled';
 exception when others then if sqlerrm<>'BANK_MOVEMENT_NOT_FOUND' then raise; end if; end;
 begin perform public.reverse_own_transfer(adj2,'남의 조정'); raise exception 'another user undid';
 exception when others then if sqlerrm<>'ORIGINAL_TRANSFER_NOT_FOUND' then raise; end if; end;
 perform set_config('request.jwt.claim.sub','57575757-0000-4000-8000-000000000001',true);
end;
$$;
-- The balanced-ledger checks run at commit; run them now on everything above.
set constraints all immediate;
rollback;
