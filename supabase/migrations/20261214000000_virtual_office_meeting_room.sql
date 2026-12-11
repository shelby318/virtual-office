-- Virtual Office — Ruang Rapat (WhatsApp grup / Telegram / Zoom).
-- Jalankan SETELAH migrasi Tahap 2, 3, 4, dan perbaikan izin service_role.
--
-- Link rapat bukan secret: disimpan per perusahaan, diatur HO/admin lewat
-- Edge Function action save_meeting_links, dan dibaca anggota aktif lewat
-- respons bootstrap/company. Zoom/WhatsApp/Telegram tidak tertanam di
-- Virtual Office; tombol membuka link eksternal perusahaan.

alter table public.companies
  add column if not exists meeting_whatsapp_url text not null default '',
  add column if not exists meeting_telegram_url text not null default '',
  add column if not exists meeting_zoom_url text not null default '';

-- Perusahaan yang sudah ada langsung mendapat ruangan 3D Ruang Rapat.
-- sort 80 menempatkannya sebelum Ruang Asisten AI (90) dan Operator Web.
insert into public.divisions(company_id, client_key, name, color, sort)
select id, 'meeting', 'Ruang Rapat', '#0891b2', 80 from public.companies
on conflict (company_id, client_key) do nothing;

-- Perusahaan baru langsung punya Ruang Rapat, Ruang Asisten AI, dan
-- Ruang Operator Web. Fungsi ini menggantikan versi Tahap 3 (yang belum
-- membuat Ruang Operator Web untuk perusahaan baru).
create or replace function public.vo_create_company(
  p_slug text, p_name text, p_telegram_id bigint, p_username text, p_display_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.companies; m public.members; d_ho uuid;
begin
  insert into public.companies(slug,name,created_by_telegram_id)
    values (p_slug,p_name,p_telegram_id) returning * into c;
  insert into public.members(company_id,telegram_id,telegram_username,display_name,role,status,approved_at)
    values (c.id,p_telegram_id,p_username,p_display_name,'ho','active',now()) returning * into m;
  insert into public.divisions(company_id,client_key,name,color,sort) values
    (c.id,'ho','Head Office','#2563eb',0),
    (c.id,'mkt','Marketing','#f59e0b',1),
    (c.id,'med','Medsos Team','#ec4899',2),
    (c.id,'meeting','Ruang Rapat','#0891b2',3),
    (c.id,'ai','Ruang Asisten AI','#0ea5e9',90),
    (c.id,'operator','Ruang Operator Web','#7c3aed',91);
  select id into d_ho from public.divisions where company_id=c.id and client_key='ho';
  insert into public.employees(company_id,client_key,member_id,division_id,name,role_title,telegram_username,presence_status)
    values (c.id,'emp-'||m.id::text,m.id,d_ho,coalesce(nullif(p_display_name,''),'Head Office'),'Head Office',coalesce(p_username,''),'online');
  insert into public.activity_log(company_id,actor_member_id,action) values (c.id,m.id,'company_created');
  return jsonb_build_object('company_id',c.id,'slug',c.slug,'member_id',m.id);
end $$;
revoke execute on function public.vo_create_company(text,text,bigint,text,text) from anon, authenticated;
grant execute on function public.vo_create_company(text,text,bigint,text,text) to service_role;
