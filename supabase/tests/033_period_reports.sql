begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-0000-4000-8000-000000000001',true);
do $$
declare s jsonb;
begin
 s:=public.year_closing(2024,null,0);
 if s->>'latest_version'<>'1' or jsonb_array_length(s->'current')<>12 then raise exception 'annual initial version'; end if;
 perform public.save_monthly_financial_closing('2024-03-01',0);
 s:=public.year_closing(2024,1);
 if not(s->>'changed')::boolean then raise exception 'monthly confirmation was not detected'; end if;
 s:=public.year_closing(2024,null,1);
 if s->>'latest_version'<>'2' or (s->>'changed')::boolean then raise exception 'annual reconfirmation'; end if;
 if public.year_closing(2024,1)#>>'{saved,snapshot,2,version}'<>'0' then raise exception 'previous annual version overwritten'; end if;
 if not exists(select from public.closing_confirmations where period='2024' and version=2 and previous_version=1 and changed_sources='["2024-03"]'::jsonb) then raise exception 'confirmation audit';end if;
end $$;
insert into public.financial_report_files(id,period,version,template,format,sections,rows,file_data)
values(gen_random_uuid(),'2024',1,'종합 금융 결산','csv','[0]','[]','YWJj');
insert into public.financial_report_downloads(report_id) select id from public.financial_report_files;
do $$begin
 if (select count(*) from public.list_financial_report_files('2024','csv','','manual','종합',false,0))<>1 then raise exception 'archive filter';end if;
end $$;
select set_config('request.jwt.claim.sub','33333333-0000-4000-8000-000000000002',true);
do $$begin
 if exists(select from public.closing_confirmations) or exists(select from public.financial_report_downloads) or exists(select from public.financial_report_files) or exists(select from public.annual_financial_closings)
 then raise exception 'report isolation failure';end if;
end $$;
rollback;
