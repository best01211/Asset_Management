begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','48484848-0000-4000-8000-000000000001',true);
do $$
declare
 bank uuid:=public.create_krw_payment_account('Target bank','asset');
 category uuid:=public.create_krw_expense_category('Target meals');
 partner uuid;
 coworker uuid;
 me uuid;
 draft uuid;
 dinner uuid;
 lunch uuid;
 report jsonb;
begin
 perform public.initialize_spending_targets();
 perform public.initialize_spending_targets();
 if (select string_agg(name,',' order by sort_order) from public.spending_targets) is distinct from '나,연인,가족,친구,동료,기타'
 then raise exception 'default targets missing or duplicated'; end if;
 select id into me from public.spending_targets where is_default;
 select id into partner from public.spending_targets where name='연인';
 select id into coworker from public.spending_targets where name='동료';

 -- A target chosen while the payment waits for review is kept when it is confirmed.
 draft:=public.create_pending_expense('Dinner',30000,'2024-05-03T19:00:00+09:00','cash',bank,category);
 perform public.set_pending_target(draft,partner);
 dinner:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 if (select target_id from public.transaction_targets where transaction_id=dinner) is distinct from partner
 then raise exception 'pending target not carried'; end if;
 draft:=public.create_pending_expense('Lunch',12000,'2024-05-04T12:00:00+09:00','cash',bank,category);
 lunch:=(public.approve_pending_expense(draft,1,gen_random_uuid())->>'transaction_id')::uuid;
 if public.set_transaction_target(lunch,coworker) is distinct from coworker
  or public.set_transaction_target(lunch,me) is distinct from me
  or exists(select 1 from public.transaction_targets where transaction_id=lunch)
 then raise exception 'choosing the default target did not clear the choice'; end if;
 perform public.set_transaction_target(lunch,coworker);
 perform public.post_account_movement('purchase_refund','2000','2024-05-05T10:00:00+09:00',gen_random_uuid(),null,null,lunch);

 report:=public.summarize_spending_by_target('2024-05-01','2024-06-01');
 if (select string_agg(t->>'name'||'='||(t->>'amount_minor')||'/'||(t->>'count'),',' order by (t->>'sort_order')::int)
   from jsonb_array_elements(report->'targets') t) is distinct from '나=0/0,연인=30000/1,가족=0/0,친구=0/0,동료=10000/1,기타=0/0'
  or report->>'total_minor' is distinct from '40000'
 then raise exception 'target totals wrong %',report; end if;

 -- Renaming and adding targets; the default target cannot be deleted, another one returns its spending to it.
 perform public.save_spending_target(coworker,'회사 동료',50);
 perform public.save_spending_target(null,'반려동물',70);
 begin
  perform public.save_spending_target(null,'연인',80);
  raise exception 'duplicate target accepted';
 exception when unique_violation then null;
 end;
 begin
  perform public.delete_spending_target(me);
  raise exception 'default target deleted';
 exception when invalid_parameter_value then null;
 end;
 perform public.delete_spending_target(coworker);
 if exists(select 1 from public.transaction_targets where transaction_id=lunch)
  or (select count(*) from public.spending_targets)<>6 then raise exception 'deleted target kept its spending'; end if;

 -- A display name never changes the ledger; the posted name comes back when cleared.
 if public.rename_transaction_merchant(dinner,' 기념일 저녁 ') is distinct from '기념일 저녁'
  or (select merchant from public.transactions where id=dinner) is distinct from 'Dinner'
  or public.rename_transaction_merchant(dinner,'') is distinct from 'Dinner'
  or exists(select 1 from public.transaction_merchant_overrides where transaction_id=dinner)
 then raise exception 'display name handling wrong'; end if;

 perform set_config('request.jwt.claim.sub','48484848-0000-4000-8000-000000000002',true);
 if exists(select 1 from public.spending_targets) or exists(select 1 from public.transaction_targets)
 then raise exception 'another user can read targets'; end if;
 begin
  perform public.set_transaction_target(dinner,null);
  raise exception 'another user set a target';
 exception when no_data_found then null;
 end;
 begin
  perform public.rename_transaction_merchant(dinner,'x');
  raise exception 'another user renamed a transaction';
 exception when no_data_found then null;
 end;
end;
$$;
rollback;
