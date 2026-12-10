-- Virtual Office Tahap 2 — multi-perusahaan terpisah.
-- Jalankan di Supabase SQL Editor / supabase db push.
-- Akses data: frontend TIDAK membaca tabel langsung. Semua lewat Edge Function
-- virtual-office-api (service role) setelah validasi Telegram initData.
-- RLS aktif di semua tabel; anon tidak diberi policy (ditolak).
-- Policy SELECT untuk role authenticated hanya bila JWT membawa claim
-- app_metadata.telegram_id (jalur masa depan); mutasi tetap via Edge Function.

create extension if not exists pgcrypto;

create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  name text not null check (char_length(name) between 1 and 80),
  color text not null default '#2563eb',
  timezone text not null default 'Asia/Jakarta',
  telegram_group_chat_id bigint,
  created_by_telegram_id bigint not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.members (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  telegram_id bigint not null,               -- ID tetap, bukan username
  telegram_username text,
  display_name text not null default '',
  role text not null default 'employee' check (role in ('ho','admin','employee','agent')),
  status text not null default 'pending' check (status in ('pending','active','archived')),
  approved_by uuid references public.members(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, telegram_id)
);
create index if not exists members_telegram_idx on public.members(telegram_id);
create index if not exists members_company_status_idx on public.members(company_id, status);

create table if not exists public.divisions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  client_key text not null,
  name text not null check (char_length(name) between 1 and 60),
  color text not null default '#0ea5e9',
  sort int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, client_key)
);

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  client_key text not null,
  member_id uuid references public.members(id) on delete set null,
  division_id uuid references public.divisions(id) on delete set null,
  name text not null check (char_length(name) between 1 and 80),
  role_title text not null default '',
  avatar_theme text not null default 'manusia' check (avatar_theme in ('manusia','anak','pet','monster')),
  avatar_color text not null default '#2563eb',
  presence_status text not null default 'offline' check (presence_status in ('online','sibuk','istirahat','offline')),
  current_task text not null default '',
  whatsapp text not null default '',
  telegram_username text not null default '',
  email text not null default '',
  is_agent boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, client_key)
);
create index if not exists employees_company_idx on public.employees(company_id) where archived_at is null;

create table if not exists public.invites (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  code_hash text not null unique,            -- hanya hash SHA-256 kode undangan
  created_by uuid references public.members(id),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  used_at timestamptz,
  used_by_telegram_id bigint,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);
create index if not exists invites_company_idx on public.invites(company_id);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  client_key text not null,
  division_id uuid references public.divisions(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  assignee_name text not null default '',
  assignee_member_id uuid references public.members(id) on delete set null,
  status text not null default 'todo' check (status in ('todo','doing','done')),
  created_by uuid references public.members(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, client_key)
);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  client_key text not null,
  body text not null check (char_length(body) between 1 and 1000),
  created_by uuid references public.members(id),
  created_at timestamptz not null default now(),
  unique (company_id, client_key)
);

create table if not exists public.attendance (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  work_date date not null,                   -- tanggal menurut zona waktu perusahaan
  clock_in_at timestamptz,                   -- jam tombol Masuk ditekan
  clock_out_at timestamptz,                  -- jam tombol Pulang ditekan
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, member_id, work_date),
  check (clock_out_at is null or clock_in_at is null or clock_out_at >= clock_in_at)
);

create table if not exists public.activity_log (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  actor_member_id uuid references public.members(id) on delete set null,
  action text not null,
  entity text not null default '',
  entity_id text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists activity_company_idx on public.activity_log(company_id, created_at desc);

-- updated_at otomatis
create or replace function public.vo_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
do $$ declare t text; begin
  foreach t in array array['companies','members','divisions','employees','tasks','attendance'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.vo_touch()', t, t);
  end loop;
end $$;

-- Batas gratis: maks 10 karyawan manusia aktif + 2 agent per perusahaan.
create or replace function public.vo_free_limit() returns trigger language plpgsql as $$
declare n int;
begin
  if new.archived_at is not null then return new; end if;
  select count(*) into n from public.employees
   where company_id = new.company_id and archived_at is null
     and is_agent = new.is_agent and id <> new.id;
  if new.is_agent and n >= 2 then raise exception 'FREE_LIMIT_AGENTS'; end if;
  if not new.is_agent and n >= 10 then raise exception 'FREE_LIMIT_EMPLOYEES'; end if;
  return new;
end $$;
drop trigger if exists employees_free_limit on public.employees;
create trigger employees_free_limit before insert or update of is_agent, archived_at, company_id
  on public.employees for each row execute function public.vo_free_limit();

-- Buat perusahaan + HO/admin awal + divisi contoh, atomik.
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
    (c.id,'med','Medsos Team','#ec4899',2);
  select id into d_ho from public.divisions where company_id=c.id and client_key='ho';
  insert into public.employees(company_id,client_key,member_id,division_id,name,role_title,telegram_username,presence_status)
    values (c.id,'emp-'||m.id::text,m.id,d_ho,coalesce(nullif(p_display_name,''),'Head Office'),'Head Office',coalesce(p_username,''),'online');
  insert into public.activity_log(company_id,actor_member_id,action) values (c.id,m.id,'company_created');
  return jsonb_build_object('company_id',c.id,'slug',c.slug,'member_id',m.id);
end $$;

-- Terima undangan: sekali pakai, kedaluwarsa 24 jam, atomik.
-- Anggota lama yang sudah active tidak perlu undangan ulang (ditangani Edge Function
-- sebelum memanggil fungsi ini); anggota archived boleh masuk lagi lewat undangan baru.
create or replace function public.vo_accept_invite(
  p_code_hash text, p_telegram_id bigint, p_username text, p_display_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare inv public.invites; m public.members;
begin
  update public.invites set used_at = now(), used_by_telegram_id = p_telegram_id
   where code_hash = p_code_hash and used_at is null and revoked_at is null
     and expires_at > now()
   returning * into inv;
  if inv.id is null then raise exception 'INVITE_INVALID_OR_EXPIRED'; end if;
  insert into public.members(company_id,telegram_id,telegram_username,display_name,role,status)
    values (inv.company_id,p_telegram_id,p_username,p_display_name,'employee','pending')
  on conflict (company_id,telegram_id) do update
    set telegram_username = excluded.telegram_username,
        display_name = excluded.display_name,
        status = case when public.members.status='active' then 'active' else 'pending' end
  returning * into m;
  insert into public.activity_log(company_id,actor_member_id,action)
    values (inv.company_id,m.id,'invite_accepted');
  return jsonb_build_object('company_id',inv.company_id,'member_id',m.id,'status',m.status);
end $$;

-- Absensi kepercayaan: tekan pertama = masuk, kedua = pulang, catat jamnya.
create or replace function public.vo_clock(p_company_id uuid, p_member_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare tz text; d date; a public.attendance; act text;
begin
  select timezone into tz from public.companies where id = p_company_id;
  if tz is null then raise exception 'COMPANY_NOT_FOUND'; end if;
  d := (now() at time zone tz)::date;
  insert into public.attendance(company_id,member_id,work_date,clock_in_at)
    values (p_company_id,p_member_id,d,now())
  on conflict (company_id,member_id,work_date) do nothing
  returning * into a;
  if a.id is not null then
    act := 'clock_in';
  else
    update public.attendance set clock_out_at = now()
     where company_id=p_company_id and member_id=p_member_id and work_date=d
       and clock_in_at is not null and clock_out_at is null
     returning * into a;
    if a.id is null then raise exception 'ATTENDANCE_ALREADY_COMPLETE'; end if;
    act := 'clock_out';
  end if;
  insert into public.activity_log(company_id,actor_member_id,action) values (p_company_id,p_member_id,act);
  return jsonb_build_object('action',act,'work_date',a.work_date,
    'clock_in_at',a.clock_in_at,'clock_out_at',a.clock_out_at);
end $$;

-- RLS: aktif semua; anon tanpa policy = ditolak.
alter table public.companies enable row level security;
alter table public.members enable row level security;
alter table public.divisions enable row level security;
alter table public.employees enable row level security;
alter table public.invites enable row level security;
alter table public.tasks enable row level security;
alter table public.announcements enable row level security;
alter table public.attendance enable row level security;
alter table public.activity_log enable row level security;

revoke all on all tables in schema public from anon;
revoke execute on function public.vo_create_company(text,text,bigint,text,text) from anon, authenticated;
revoke execute on function public.vo_accept_invite(text,bigint,text,text) from anon, authenticated;
revoke execute on function public.vo_clock(uuid,uuid) from anon, authenticated;

-- Baca langsung hanya untuk JWT authenticated yang membawa telegram_id dan
-- merupakan anggota active perusahaan terkait (mutasi tetap via Edge Function).
create or replace function public.vo_jwt_telegram_id() returns bigint
language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb
    #>> '{app_metadata,telegram_id}','')::bigint
$$;
create or replace function public.vo_is_member(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.members
    where company_id=p_company and telegram_id=public.vo_jwt_telegram_id()
      and status='active')
$$;

do $$ declare t text; begin
  foreach t in array array['divisions','employees','tasks','announcements'] loop
    execute format('drop policy if exists %I_member_read on public.%I', t, t);
    execute format('create policy %I_member_read on public.%I for select to authenticated using (public.vo_is_member(company_id))', t, t);
  end loop;
end $$;
drop policy if exists companies_member_read on public.companies;
create policy companies_member_read on public.companies for select to authenticated
  using (public.vo_is_member(id));
drop policy if exists members_company_read on public.members;
create policy members_company_read on public.members for select to authenticated
  using (public.vo_is_member(company_id));
-- Absensi: hanya milik sendiri (admin membaca lewat Edge Function).
drop policy if exists attendance_own_read on public.attendance;
create policy attendance_own_read on public.attendance for select to authenticated
  using (exists(select 1 from public.members m where m.id=member_id
    and m.telegram_id=public.vo_jwt_telegram_id() and m.status='active'));
-- invites & activity_log: tidak ada policy baca langsung (hanya Edge Function/admin).
