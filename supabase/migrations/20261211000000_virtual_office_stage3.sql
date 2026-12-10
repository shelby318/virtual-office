-- Virtual Office Tahap 3 — Ruang Asisten AI, secret AI perusahaan,
-- jadwal agent, dan link Google Drive admin.
-- Jalankan SETELAH migrasi Tahap 2 di Supabase SQL Editor / supabase db push.
--
-- Keamanan API key:
-- * Key perusahaan disimpan terenkripsi (AES-GCM oleh Edge Function) di
--   public.company_ai_secrets.
-- * Tabel itu RLS aktif TANPA policy apa pun dan hak anon/authenticated
--   dicabut: frontend dan karyawan TIDAK bisa membacanya sama sekali.
-- * Hanya Edge Function (service role) yang membaca/menulisnya, dan Edge
--   Function tidak pernah mengembalikan key ke frontend — hanya status
--   terpasang + provider + model.

create extension if not exists pgcrypto;

-- Link Google Drive admin (bukan secret; diatur HO/admin, dibaca anggota).
alter table public.companies
  add column if not exists google_drive_url text not null default '';

-- Jenis kelamin avatar ikut tersimpan server (Tahap 1-2 hanya lokal).
alter table public.employees
  add column if not exists gender text not null default 'laki'
  check (gender in ('laki','perempuan'));

-- Instruksi/peran agent disimpan di baris karyawan agent (is_agent=true).
alter table public.employees
  add column if not exists agent_instructions text not null default '';

-- Hasil kerja agent masuk papan tugas yang sama.
alter table public.tasks
  add column if not exists assignee_client_key text not null default '',
  add column if not exists result text not null default '',
  add column if not exists run_error text not null default '',
  add column if not exists completed_at timestamptz;

-- Secret AI per perusahaan: satu provider/model/key aktif per perusahaan.
create table if not exists public.company_ai_secrets (
  company_id uuid primary key references public.companies(id) on delete cascade,
  provider text not null check (provider in ('groq','openrouter','custom')),
  base_url text not null,
  model text not null check (char_length(model) between 1 and 160),
  api_key_ciphertext text not null,        -- AES-GCM, base64(iv || ciphertext)
  updated_by uuid references public.members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.company_ai_secrets enable row level security;
revoke all on public.company_ai_secrets from anon, authenticated;
-- Sengaja TIDAK ada policy: hanya service role (Edge Function) yang bisa akses.

drop trigger if exists company_ai_secrets_touch on public.company_ai_secrets;
create trigger company_ai_secrets_touch before update on public.company_ai_secrets
  for each row execute function public.vo_touch();

-- Riwayat chat dengan agent (tanpa API key, tentu saja).
create table if not exists public.agent_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  agent_client_key text not null,
  member_id uuid references public.members(id) on delete set null,
  role text not null check (role in ('user','assistant')),
  body text not null check (char_length(body) between 1 and 8000),
  created_at timestamptz not null default now()
);
create index if not exists agent_messages_company_idx
  on public.agent_messages(company_id, created_at desc);
alter table public.agent_messages enable row level security;
revoke all on public.agent_messages from anon, authenticated;

-- Jadwal otomatis agent, diatur HO/admin.
-- frequency 'interval': jalan tiap interval_hours jam.
-- frequency 'daily': jalan tiap hari pukul daily_time zona waktu perusahaan.
create table if not exists public.agent_schedules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  agent_client_key text not null,
  title text not null check (char_length(title) between 1 and 200),
  prompt text not null check (char_length(prompt) between 1 and 4000),
  frequency text not null default 'daily' check (frequency in ('interval','daily')),
  interval_hours int check (interval_hours between 1 and 168),
  daily_time time,
  enabled boolean not null default true,
  next_run_at timestamptz not null default now(),
  last_run_at timestamptz,
  last_status text not null default '',
  created_by uuid references public.members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((frequency='interval' and interval_hours is not null)
      or (frequency='daily' and daily_time is not null))
);
create index if not exists agent_schedules_due_idx
  on public.agent_schedules(next_run_at) where enabled;
alter table public.agent_schedules enable row level security;
revoke all on public.agent_schedules from anon, authenticated;

drop trigger if exists agent_schedules_touch on public.agent_schedules;
create trigger agent_schedules_touch before update on public.agent_schedules
  for each row execute function public.vo_touch();

-- Divisi khusus Ruang Asisten AI untuk perusahaan yang sudah ada.
insert into public.divisions(company_id, client_key, name, color, sort)
select id, 'ai', 'Ruang Asisten AI', '#0ea5e9', 90 from public.companies
on conflict (company_id, client_key) do nothing;

-- Perusahaan baru (RPC Tahap 2) juga langsung punya Ruang Asisten AI.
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
    (c.id,'ai','Ruang Asisten AI','#0ea5e9',90);
  select id into d_ho from public.divisions where company_id=c.id and client_key='ho';
  insert into public.employees(company_id,client_key,member_id,division_id,name,role_title,telegram_username,presence_status)
    values (c.id,'emp-'||m.id::text,m.id,d_ho,coalesce(nullif(p_display_name,''),'Head Office'),'Head Office',coalesce(p_username,''),'online');
  insert into public.activity_log(company_id,actor_member_id,action) values (c.id,m.id,'company_created');
  return jsonb_build_object('company_id',c.id,'slug',c.slug,'member_id',m.id);
end $$;
revoke execute on function public.vo_create_company(text,text,bigint,text,text) from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Pemicu jadwal di server (realistis di Supabase):
-- pg_cron memanggil Edge Function tiap 5 menit lewat pg_net; Edge Function
-- menjalankan jadwal yang sudah jatuh tempo. URL function + cron secret
-- disimpan di Vault, BUKAN di kode/repo. Pasang sekali setelah deploy:
--
--   select public.vo_setup_agent_cron(
--     'https://<project-ref>.supabase.co/functions/v1/virtual-office-api',
--     '<cron-secret-acak-yang-sama-dengan-secret-VO_CRON_SECRET>');
--
-- Batasan: pg_cron/pg_net harus tersedia di project (Supabase: aktifkan di
-- Database > Extensions bila belum). Bila tidak tersedia, jadwal tetap
-- tersimpan dan bisa dijalankan manual dari UI ("Jalankan jadwal jatuh
-- tempo") atau dipicu layanan cron eksternal yang memanggil action
-- run_due_schedules dengan header x-vo-cron-secret.
create or replace function public.vo_setup_agent_cron(p_function_url text, p_cron_secret text)
returns text language plpgsql security definer set search_path = public as $$
begin
  create extension if not exists pg_cron;
  create extension if not exists pg_net;
  -- Simpan/segarkan secret di Vault.
  delete from vault.secrets where name in ('vo_function_url','vo_cron_secret');
  perform vault.create_secret(p_function_url, 'vo_function_url');
  perform vault.create_secret(p_cron_secret, 'vo_cron_secret');
  perform cron.unschedule('virtual-office-agent-schedules')
    where exists (select 1 from cron.job where jobname='virtual-office-agent-schedules');
  perform cron.schedule('virtual-office-agent-schedules', '*/5 * * * *', $cron$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name='vo_function_url'),
      headers := jsonb_build_object(
        'content-type','application/json',
        'x-vo-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='vo_cron_secret')),
      body := jsonb_build_object('action','run_due_schedules','payload',jsonb_build_object())
    );
  $cron$);
  return 'cron terpasang: virtual-office-agent-schedules tiap 5 menit';
end $$;
revoke execute on function public.vo_setup_agent_cron(text,text) from anon, authenticated;
