begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','47474747-0000-4000-8000-000000000001',true);
do $$
declare
 owner_id uuid := auth.uid();
 bank uuid; card uuid; failed text; row public.payment_cards%rowtype;
 img text := 'https://d1c5n4ri2guedi.cloudfront.net/card/13/card_img/28201/13card.png';
begin
 insert into public.financial_accounts(user_id,name,kind) values(owner_id,'Gorilla bank','asset') returning id into bank;
 card := public.save_payment_card(jsonb_build_object('name','Gorilla check','kind','check','account_id',bank));

 -- Linking keeps the product number, image and time, and is audited once.
 if not public.link_payment_card_gorilla(card,13,img) then raise exception 'LINK_RESULT'; end if;
 select * into row from public.payment_cards where id=card;
 if row.gorilla_id<>13 or row.image_url<>img or row.gorilla_synced_at is null then raise exception 'LINK_SAVED %',row; end if;
 perform public.link_payment_card_gorilla(card,13,img);
 if (select count(*) from public.audit_logs where entity_id=card and action='link_gorilla')<>1 then raise exception 'LINK_AUDIT'; end if;

 -- Saving the card again keeps the link.
 perform public.save_payment_card(jsonb_build_object('id',card,'name','Gorilla renamed','kind','check','account_id',bank));
 if (select gorilla_id from public.payment_cards where id=card)<>13 then raise exception 'LINK_KEPT'; end if;

 -- A link without an image is allowed; an image from elsewhere is not.
 perform public.link_payment_card_gorilla(card,618,null);
 if (select image_url from public.payment_cards where id=card) is not null then raise exception 'NO_IMAGE'; end if;
 begin perform public.link_payment_card_gorilla(card,13,'https://evil.example.com/card/13/x.png'); exception when others then failed:=sqlerrm; end;
 if failed is distinct from 'INVALID_INPUT' then raise exception 'FOREIGN_IMAGE %',failed; end if;
 failed:=null;
 begin perform public.link_payment_card_gorilla(card,null,img); exception when others then failed:=sqlerrm; end;
 if failed is distinct from 'INVALID_INPUT' then raise exception 'IMAGE_WITHOUT_ID %',failed; end if;

 perform set_config('test.gorilla_card',card::text,true);

 -- Clearing removes everything.
 if public.link_payment_card_gorilla(card,null,null) then raise exception 'UNLINK_RESULT'; end if;
 select * into row from public.payment_cards where id=card;
 if row.gorilla_id is not null or row.image_url is not null or row.gorilla_synced_at is not null then raise exception 'UNLINK_SAVED'; end if;
end $$;

-- Another user cannot link the card.
select set_config('request.jwt.claim.sub','47474747-0000-4000-8000-000000000002',true);
do $$
declare failed text;
begin
 begin
  perform public.link_payment_card_gorilla(current_setting('test.gorilla_card')::uuid,13,null);
 exception when others then failed:=sqlerrm; end;
 if failed is distinct from 'CARD_NOT_FOUND' then raise exception 'OTHER_USER %',failed; end if;
end $$;
rollback;
