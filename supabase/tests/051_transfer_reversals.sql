begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','51515151-0000-4000-8000-000000000001',true);
do $$
declare
 sh uuid:=public.create_krw_payment_account('신한 통장','asset');
 kb uuid:=public.create_krw_payment_account('K뱅크 통장','asset');
 other uuid:=public.create_krw_payment_account('다른 통장','asset');
 r jsonb; e1 uuid; e2 uuid; e3 uuid; e4 uuid; e5 uuid; e6 uuid; e7 uuid; e8 uuid; e10 uuid;
 tx1 uuid; tx2 uuid; tx3 uuid; tx4 uuid; txa uuid; txb uuid; rev uuid; n int;
begin
 -- 1. The withdrawal is recorded as a transfer before the deposit arrives: the deposit joins that transfer.
 r:=public.ingest_bank_movement('t:e1','com.shinhan.sbanking','2026-12-01T12:29:09+09',sh,'out',50000,'2026-12-01T12:29:00+09',null);
 e1:=(r->>'bank_movement_id')::uuid;
 tx1:=(public.resolve_bank_movement(e1,1,'transfer',null,kb)->>'transaction_id')::uuid;
 r:=public.ingest_bank_movement('t:e2','com.kbankwith.smartbank','2026-12-01T12:30:18+09',kb,'in',50000,'2026-12-01T12:29:10+09','노진우 생활통장');
 e2:=(r->>'bank_movement_id')::uuid;
 if (r->>'attached_transaction_id')::uuid is distinct from tx1 or (r->>'pair_id')::uuid is distinct from e1 then
  raise exception 'late deposit not attached: %',r; end if;
 if (select status||'/'||resolution||'/'||transaction_id::text from public.bank_movements where id=e2)<>'confirmed/transfer/'||tx1::text
  or (select pair_id from public.bank_movements where id=e1) is distinct from e2 then raise exception 'attach state wrong'; end if;
 r:=public.ingest_bank_movement('t:e2','com.kbankwith.smartbank','2026-12-01T12:30:18+09',kb,'in',50000,'2026-12-01T12:29:10+09','노진우 생활통장');
 if (r->>'replayed')::boolean is not true or (r->>'attached_transaction_id')::uuid is distinct from tx1 then raise exception 'attach replay %',r; end if;
 if exists (select 1 from public.list_bank_movements(100)) then raise exception 'attached deposit still waits for review'; end if;

 -- 2. A second real transfer of the same amount the same day pairs on its own and is not merged into the first.
 r:=public.ingest_bank_movement('t:e3','com.shinhan.sbanking','2026-12-01T15:00:09+09',sh,'out',50000,'2026-12-01T15:00:00+09',null);
 e3:=(r->>'bank_movement_id')::uuid;
 if r->>'attached_transaction_id' is not null then raise exception 'second withdrawal attached to the first transfer'; end if;
 r:=public.ingest_bank_movement('t:e4','com.kbankwith.smartbank','2026-12-01T15:00:20+09',kb,'in',50000,'2026-12-01T15:00:05+09',null);
 e4:=(r->>'bank_movement_id')::uuid;
 if (r->>'pair_id')::uuid is distinct from e3 or r->>'attached_transaction_id' is not null then raise exception 'second pair wrong %',r; end if;
 tx2:=(public.resolve_bank_movement(e3,1,'transfer')->>'transaction_id')::uuid;
 if tx2=tx1 then raise exception 'second transfer reused the first'; end if;
 select count(*) into n from public.transactions where kind='own_transfer' and amount_minor=50000;
 if n<>2 then raise exception 'expected 2 transfers of 50000, got %',n; end if;

 -- 3. Two transfers within ten minutes, each recorded from its withdrawal: each deposit joins its own transfer.
 e5:=(public.ingest_bank_movement('t:e5','com.shinhan.sbanking','2026-12-01T16:00:09+09',sh,'out',30000,'2026-12-01T16:00:00+09',null)->>'bank_movement_id')::uuid;
 tx3:=(public.resolve_bank_movement(e5,1,'transfer',null,kb)->>'transaction_id')::uuid;
 e6:=(public.ingest_bank_movement('t:e6','com.shinhan.sbanking','2026-12-01T16:03:09+09',sh,'out',30000,'2026-12-01T16:03:00+09',null)->>'bank_movement_id')::uuid;
 if (select status from public.bank_movements where id=e6)<>'pending_review' then raise exception 'withdrawal joined a transfer that has one'; end if;
 tx4:=(public.resolve_bank_movement(e6,1,'transfer',null,kb)->>'transaction_id')::uuid;
 -- A deposit of the same amount into an account the transfers did not reach stays for review.
 r:=public.ingest_bank_movement('t:o1','com.example.bank','2026-12-01T16:01:09+09',other,'in',30000,'2026-12-01T16:01:00+09',null);
 if r->>'attached_transaction_id' is not null then raise exception 'deposit into another account attached'; end if;
 r:=public.ingest_bank_movement('t:e7','com.kbankwith.smartbank','2026-12-01T16:00:30+09',kb,'in',30000,'2026-12-01T16:00:10+09',null);
 e7:=(r->>'bank_movement_id')::uuid;
 if (r->>'attached_transaction_id')::uuid is distinct from tx3 then raise exception 'first close deposit wrong %',r; end if;
 r:=public.ingest_bank_movement('t:e8','com.kbankwith.smartbank','2026-12-01T16:03:30+09',kb,'in',30000,'2026-12-01T16:03:10+09',null);
 e8:=(r->>'bank_movement_id')::uuid;
 if (r->>'attached_transaction_id')::uuid is distinct from tx4 then raise exception 'second close deposit wrong %',r; end if;
 -- A third deposit has no transfer left without a deposit.
 r:=public.ingest_bank_movement('t:e9','com.kbankwith.smartbank','2026-12-01T16:04:30+09',kb,'in',30000,'2026-12-01T16:04:10+09',null);
 if r->>'attached_transaction_id' is not null then raise exception 'third deposit attached'; end if;

 -- 4. A duplicate transfer is corrected; its deposit moves to the transfer it belongs to.
 txa:=(public.post_account_movement('own_transfer','20000','2026-12-01T18:00:00+09',gen_random_uuid(),sh,kb,null)->>'transaction_id')::uuid;
 txb:=(public.post_account_movement('own_transfer','20000','2026-12-01T18:00:30+09',gen_random_uuid(),sh,kb,null)->>'transaction_id')::uuid;
 r:=public.ingest_bank_movement('t:e10','com.kbankwith.smartbank','2026-12-01T18:00:40+09',kb,'in',20000,'2026-12-01T18:00:20+09',null);
 e10:=(r->>'bank_movement_id')::uuid;
 if (r->>'attached_transaction_id')::uuid is distinct from txb then raise exception 'deposit should join the closest transfer %',r; end if;
 begin perform public.reverse_own_transfer(txb,'  '); raise exception 'blank reason accepted';
 exception when invalid_parameter_value then null; end;
 r:=public.reverse_own_transfer(txb,'같은 이체가 두 번 기록됨');
 rev:=(r->>'transaction_id')::uuid;
 if (r->>'replayed')::boolean or (r->>'attached_movements')::int<>1 or (r->>'returned_movements')::int<>0 then raise exception 'reversal result %',r; end if;
 if (select transaction_id from public.bank_movements where id=e10) is distinct from txa
  or (select status from public.bank_movements where id=e10)<>'confirmed' then raise exception 'deposit did not move to the remaining transfer'; end if;
 if (select kind||'/'||amount_minor||'/'||occurred_at::text from public.transactions where id=rev)
  <>(select 'transfer_reversal/20000/'||occurred_at::text from public.transactions where id=txb) then raise exception 'reversal row wrong'; end if;
 if (select account_id from public.ledger_entries where transaction_id=rev and side='debit')<>sh
  or (select account_id from public.ledger_entries where transaction_id=rev and side='credit')<>kb then raise exception 'reversal entries wrong'; end if;
 if (public.reverse_own_transfer(txb,'같은 이체가 두 번 기록됨')->>'replayed')::boolean is not true then raise exception 'replay not returned'; end if;
 begin perform public.reverse_own_transfer(txb,'다른 사유'); raise exception 'second correction accepted';
 exception when unique_violation then if sqlerrm<>'TRANSFER_ALREADY_REVERSED' then raise; end if; end;
 begin perform public.reverse_own_transfer(rev,'정정의 정정'); raise exception 'correction of a correction accepted';
 exception when no_data_found then null; end;
 -- A corrected transfer takes no more movements.
 r:=public.ingest_bank_movement('t:e11','com.kbankwith.smartbank','2026-12-01T18:01:00+09',kb,'in',20000,'2026-12-01T18:00:30+09',null);
 if r->>'attached_transaction_id' is not null then raise exception 'deposit joined a corrected transfer'; end if;
 -- Correcting a transfer whose movements belong nowhere else sends them back to review.
 r:=public.reverse_own_transfer(tx2,'테스트');
 if (r->>'returned_movements')::int<>2 then raise exception 'pair not returned %',r; end if;
 if (select count(*) from public.list_bank_movements(100) l where l.id in (e3,e4))<>2 then raise exception 'returned pair not listed'; end if;
 if (select pair_id from public.bank_movements where id=e3) is distinct from e4 then raise exception 'returned pair lost its pairing'; end if;
 if (select count(*) from public.transfer_reversals)<>2 then raise exception 'reversal records missing'; end if;

 -- Another user corrects nothing.
 perform set_config('request.jwt.claim.sub','51515151-0000-4000-8000-000000000002',true);
 begin perform public.reverse_own_transfer(tx1,'남의 이체'); raise exception 'another user corrected a transfer';
 exception when no_data_found then null; end;
 if exists (select 1 from public.transfer_reversals) then raise exception 'another user reads corrections'; end if;
 perform set_config('request.jwt.claim.sub','51515151-0000-4000-8000-000000000001',true);
end;
$$;
-- The balanced-ledger checks run at commit; run them now on everything above.
set constraints all immediate;
rollback;
