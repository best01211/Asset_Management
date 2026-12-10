-- A card can point at the same product on CardGorilla, a public card comparison site, so the web can show the card
-- image and offer a benefit draft from it. Only the product number and its image link are kept; the benefit text is
-- read again when the user asks and becomes terms only after the user checks and saves them.
alter table public.payment_cards
 add column gorilla_id integer check (gorilla_id between 1 and 99999999),
 add column image_url text check (length(image_url)<=500 and image_url ~ '^https://[a-z0-9-]+\.cloudfront\.net/card/[0-9]+/[^[:space:]"''<>]+$'),
 add column gorilla_synced_at timestamptz,
 add constraint payment_cards_gorilla_link check ((gorilla_id is null)=(gorilla_synced_at is null) and (gorilla_id is not null or image_url is null));

-- Links a card to a CardGorilla product, refreshes the link, or clears it (p_gorilla_id null). Audited.
create function public.link_payment_card_gorilla(p_card_id uuid,p_gorilla_id integer,p_image_url text) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); old public.payment_cards%rowtype;
begin
 if uid is null then raise exception 'AUTH_REQUIRED' using errcode='28000'; end if;
 if p_card_id is null or (p_gorilla_id is null and p_image_url is not null) or p_gorilla_id not between 1 and 99999999
  or length(p_image_url)>500 or p_image_url !~ '^https://[a-z0-9-]+\.cloudfront\.net/card/[0-9]+/[^[:space:]"''<>]+$' then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 select * into old from public.payment_cards where user_id=uid and id=p_card_id for update;
 if not found then raise exception 'CARD_NOT_FOUND' using errcode='P0002'; end if;
 update public.payment_cards set gorilla_id=p_gorilla_id,image_url=p_image_url,
  gorilla_synced_at=case when p_gorilla_id is null then null else now() end
 where user_id=uid and id=p_card_id;
 if old.gorilla_id is distinct from p_gorilla_id then
  insert into public.audit_logs(user_id,entity_type,entity_id,action,details)
  values(uid,'payment_card',p_card_id,case when p_gorilla_id is null then 'unlink_gorilla' else 'link_gorilla' end,
   jsonb_build_object('from',old.gorilla_id,'to',p_gorilla_id));
 end if;
 return p_gorilla_id is not null;
end;
$$;

revoke all on function public.link_payment_card_gorilla(uuid,integer,text) from public,anon;
grant execute on function public.link_payment_card_gorilla(uuid,integer,text) to authenticated;
