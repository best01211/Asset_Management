begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','49494949-0000-4000-8000-000000000001',true);
do $$
declare
 a uuid:=public.create_krw_payment_account('우리 통장','asset');
 b uuid:=public.create_krw_payment_account('신한 통장','asset');
 c uuid:=public.create_krw_payment_account('토스 통장','asset');
 cash uuid:=public.create_krw_payment_account('현금','asset');
 misc uuid:=public.create_krw_expense_category('은행 테스트 지출');
 interest uuid;
 r jsonb; e1 uuid; e2 uuid; e3 uuid; e4 uuid; e5 uuid; t jsonb; n int;
begin
 perform public.initialize_category_catalog();
 select id into interest from public.categories where system_key='investment/1';
 r:=public.ingest_bank_movement('test:e1','com.wooribank.smart.npib','2026-12-12T23:09:10+09',a,'out',50000,'2026-12-12T23:09:00+09',' 토스 노진우 ');
 e1:=(r->>'bank_movement_id')::uuid;
 if r->>'pair_id' is not null then raise exception 'e1 paired early'; end if;
 r:=public.ingest_bank_movement('test:e2','com.shinhan.sbanking','2026-12-12T23:09:40+09',b,'in',50000,'2026-12-12T23:09:00+09','노진우');
 e2:=(r->>'bank_movement_id')::uuid;
 if (r->>'pair_id')::uuid is distinct from e1 then raise exception 'e2 not paired with e1: %',r; end if;
 if (select pair_id from public.bank_movements where id=e1) is distinct from e2 then raise exception 'pair not symmetric'; end if;
 r:=public.ingest_bank_movement('test:e2','com.shinhan.sbanking','2026-12-12T23:09:40+09',b,'in',50000,'2026-12-12T23:09:00+09','노진우');
 if (r->>'replayed')::boolean is not true or (r->>'bank_movement_id')::uuid<>e2 then raise exception 'replay wrong %',r; end if;
 begin
  perform public.ingest_bank_movement('test:e2','com.shinhan.sbanking','2026-12-12T23:09:40+09',b,'in',51000,'2026-12-12T23:09:00+09','노진우');
  raise exception 'changed replay accepted';
 exception when unique_violation then null; end;
 -- same account opposite direction does not pair; different amount does not pair
 r:=public.ingest_bank_movement('test:e3','com.wooribank.smart.npib','2026-12-12T23:20:10+09',a,'out',7000,'2026-12-12T23:20:00+09','동네가게');
 e3:=(r->>'bank_movement_id')::uuid;
 r:=public.ingest_bank_movement('test:e4','viva.republica.toss','2026-12-12T23:21:10+09',c,'in',30000,'2026-12-12T23:21:00+09',null);
 e4:=(r->>'bank_movement_id')::uuid;
 if r->>'pair_id' is not null then raise exception 'e4 paired with different amount'; end if;
 r:=public.ingest_bank_movement('test:e5','com.shinhan.sbanking','2026-12-12T23:30:10+09',b,'out',1000,'2026-12-12T23:30:00+09','x');
 e5:=(r->>'bank_movement_id')::uuid;
 begin
  perform public.ingest_bank_movement('test:e6','com.shinhan.sbanking','2026-12-12T23:30:10+09',cash,'sideways',1000,'2026-12-12T23:30:00+09','x');
  raise exception 'bad direction accepted';
 exception when invalid_parameter_value then null; end;

 select count(*) into n from public.list_bank_movements(100) l where l.id in (e1,e2,e3,e4,e5);
 if n<>5 then raise exception 'list has % of 5',n; end if;
 if exists (select 1 from public.list_notification_recovery(null,null,101) x where x.device_event_id like 'test:%')
 then raise exception 'movement events still in recovery list'; end if;

 -- validation
 begin perform public.resolve_bank_movement(e3,1,'income',interest,null); raise exception 'income on out accepted';
 exception when invalid_parameter_value then null; end;
 begin perform public.resolve_bank_movement(e2,1,'transfer',null,c); raise exception 'other account on pair accepted';
 exception when invalid_parameter_value then null; end;

 r:=public.resolve_bank_movement(e2,1,'transfer');
 select jsonb_build_object('kind',tx.kind,'amount',tx.amount_minor,'at',tx.occurred_at,
  'debit',(select account_id from public.ledger_entries where transaction_id=tx.id and side='debit'),
  'credit',(select account_id from public.ledger_entries where transaction_id=tx.id and side='credit')) into t
 from public.transactions tx where tx.id=(r->>'transaction_id')::uuid;
 if t->>'kind'<>'own_transfer' or (t->>'debit')::uuid<>b or (t->>'credit')::uuid<>a or (t->>'amount')::bigint<>50000 then raise exception 'transfer wrong %',t; end if;
 if (select count(*) from public.bank_movements where id in (e1,e2) and status='confirmed' and resolution='transfer')<>2 then raise exception 'pair not both confirmed'; end if;
 begin perform public.resolve_bank_movement(e1,1,'dismiss'); raise exception 'stale accepted';
 exception when raise_exception then if sqlerrm<>'STALE_OR_NOT_REVIEWABLE' then raise; end if; end;

 r:=public.resolve_bank_movement(e3,1,'expense',misc);
 select jsonb_build_object('kind',kind,'merchant',merchant,'amount',amount_minor) into t from public.transactions where id=(r->>'transaction_id')::uuid;
 if t->>'kind'<>'purchase_cash' or t->>'merchant'<>'동네가게' then raise exception 'expense wrong %',t; end if;
 begin perform public.resolve_bank_movement(e3,2,'expense',misc); raise exception 'replayed resolve accepted';
 exception when raise_exception then if sqlerrm<>'STALE_OR_NOT_REVIEWABLE' then raise; end if; end;
 r:=public.resolve_bank_movement(e4,1,'income',interest);
 if (select kind from public.transactions where id=(r->>'transaction_id')::uuid)<>'income' then raise exception 'income wrong'; end if;
 -- pair splitting: new pair, one side as expense leaves the other pending and unpaired
 r:=public.ingest_bank_movement('test:p1','com.shinhan.sbanking','2026-12-12T23:40:10+09',b,'out',2000,'2026-12-12T23:40:00+09','y');
 e1:=(r->>'bank_movement_id')::uuid;
 r:=public.ingest_bank_movement('test:p2','viva.republica.toss','2026-12-12T23:40:30+09',c,'in',2000,'2026-12-12T23:40:00+09','y');
 e2:=(r->>'bank_movement_id')::uuid;
 if (r->>'pair_id')::uuid is distinct from e1 then raise exception 'p pair missing'; end if;
 r:=public.resolve_bank_movement(e1,1,'expense',misc);
 if (select pair_id from public.bank_movements where id=e2) is not null or (select status from public.bank_movements where id=e2)<>'pending_review'
 then raise exception 'partner not released'; end if;
 r:=public.resolve_bank_movement(e2,2,'transfer',null,a);
 select jsonb_build_object('kind',tx.kind,'debit',(select account_id from public.ledger_entries where transaction_id=tx.id and side='debit'),
  'credit',(select account_id from public.ledger_entries where transaction_id=tx.id and side='credit')) into t
 from public.transactions tx where tx.id=(r->>'transaction_id')::uuid;
 if (t->>'debit')::uuid<>c or (t->>'credit')::uuid<>a then raise exception 'unpaired in transfer wrong %',t; end if;
 r:=public.resolve_bank_movement(e5,1,'dismiss');
 if r->>'status'<>'dismissed' then raise exception 'dismiss wrong %',r; end if;
 if exists (select 1 from public.list_bank_movements(100)) then raise exception 'decided movements still listed'; end if;

 -- Another user sees and decides none of them.
 perform set_config('request.jwt.claim.sub','49494949-0000-4000-8000-000000000002',true);
 if exists (select 1 from public.bank_movements) then raise exception 'another user reads movements'; end if;
 begin
  perform public.resolve_bank_movement(e2,3,'dismiss');
  raise exception 'another user resolved a movement';
 exception when no_data_found then null; end;
 begin
  perform public.ingest_bank_movement('test:x','com.shinhan.sbanking','2026-12-12T23:50:10+09',b,'in',1000,'2026-12-12T23:50:00+09',null);
  raise exception 'another user used a foreign account';
 exception when invalid_parameter_value then null; end;
end;
$$;
rollback;
