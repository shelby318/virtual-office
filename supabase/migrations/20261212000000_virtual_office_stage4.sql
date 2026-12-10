-- Virtual Office Tahap 4: bahasa Sunda/Jawa (frontend), musik MP3,
-- editor dekorasi, Ruang Operator Web (antrean worker browser eksternal).
-- Jalankan setelah migrasi Tahap 2 dan Tahap 3.
--
-- JUJUR soal Operator Web: Supabase TIDAK menjalankan browser agent.
-- Tugas operator masuk antrean operator_jobs; worker browser eksternal
-- (komputer/server admin sendiri) mengambil tugas lewat Edge Function
-- dengan secret khusus perusahaan, lalu mengirim hasil. Tanpa worker,
-- tugas tetap berstatus queued.

-- Jenis agent: assistant (Ruang Asisten AI) atau operator (Ruang Operator Web).
-- Batas gratis total 2 agent ditegakkan trigger Tahap 2 yang sudah ada.
alter table public.employees
  add column if not exists agent_kind text not null default 'assistant'
  check (agent_kind in ('assistant','operator'));

-- Tugas operator tetap tampil di papan tugas yang sama.
alter table public.tasks
  add column if not exists kind text not null default 'normal'
    check (kind in ('normal','operator')),
  add column if not exists operator_status text
    check (operator_status in ('queued','running','done','failed')),
  add column if not exists operator_site_id uuid;

-- Bucket musik privat per perusahaan. Akses hanya lewat signed URL yang
-- dibuat Edge Function (service role); anon/authenticated tanpa policy.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('virtual-office-music', 'virtual-office-music', false, 10485760,
        array['audio/mpeg','audio/mp3','audio/x-mpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.music_tracks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  title text not null,
  storage_path text not null unique,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  created_by uuid references public.members(id),
  created_at timestamptz not null default now()
);
create index if not exists music_tracks_company_idx
  on public.music_tracks(company_id, created_at);

-- Dekorasi siap pakai per ruangan (client_key divisi).
create table if not exists public.room_decor (
  company_id uuid not null references public.companies(id) on delete cascade,
  room_client_key text not null,
  preset text not null default 'standar'
    check (preset in ('standar','hangat','minimal','ceria')),
  wall_color text not null default '',
  accent_color text not null default '',
  updated_by uuid references public.members(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, room_client_key)
);

-- Website/akun yang disetujui HO/admin untuk Operator Web.
-- Hanya label akun; kata sandi TIDAK PERNAH disimpan di sini.
create table if not exists public.operator_sites (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null,
  url text not null,
  account_label text not null default '',
  approved_by uuid references public.members(id),
  created_at timestamptz not null default now(),
  unique (company_id, url)
);
create index if not exists operator_sites_company_idx
  on public.operator_sites(company_id, created_at);

do $$ begin
  alter table public.tasks
    add constraint tasks_operator_site_fk
    foreign key (operator_site_id) references public.operator_sites(id)
    on delete set null;
exception when duplicate_object then null; end $$;

-- Antrean tugas Operator Web untuk worker browser eksternal.
create table if not exists public.operator_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  site_id uuid references public.operator_sites(id) on delete set null,
  agent_client_key text not null default '',
  instruction text not null,
  status text not null default 'queued'
    check (status in ('queued','running','done','failed')),
  claimed_by text not null default '',
  claimed_at timestamptz,
  heartbeat_at timestamptz,
  result text not null default '',
  error text not null default '',
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists operator_jobs_queue_idx
  on public.operator_jobs(company_id, status, created_at);

-- Secret worker per perusahaan: hanya hash SHA-256 yang disimpan.
-- Nilai mentah ditampilkan sekali ke HO/admin saat dibuat/dirotasi.
create table if not exists public.company_worker_secrets (
  company_id uuid primary key references public.companies(id) on delete cascade,
  secret_hash text not null,
  updated_by uuid references public.members(id),
  updated_at timestamptz not null default now()
);

create table if not exists public.company_worker_status (
  company_id uuid primary key references public.companies(id) on delete cascade,
  worker_name text not null default '',
  last_seen_at timestamptz not null default now()
);

-- Semua tabel baru: RLS aktif, tanpa policy baca untuk anon/authenticated.
-- Jalur satu-satunya adalah Edge Function (service role) yang mengecek
-- peran HO/admin untuk musik/dekorasi/website/secret.
alter table public.music_tracks enable row level security;
alter table public.room_decor enable row level security;
alter table public.operator_sites enable row level security;
alter table public.operator_jobs enable row level security;
alter table public.company_worker_secrets enable row level security;
alter table public.company_worker_status enable row level security;
revoke all on public.music_tracks, public.room_decor, public.operator_sites,
  public.operator_jobs, public.company_worker_secrets,
  public.company_worker_status from anon, authenticated;

-- Klaim atomik satu tugas antre oleh worker eksternal.
create or replace function public.vo_claim_operator_job(
  p_company_id uuid, p_worker_name text)
returns setof public.operator_jobs
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from public.operator_jobs
   where company_id = p_company_id and status = 'queued'
   order by created_at asc
   for update skip locked
   limit 1;
  if v_id is null then return; end if;
  update public.operator_jobs
     set status = 'running', claimed_by = coalesce(p_worker_name,'worker'),
         claimed_at = now(), heartbeat_at = now()
   where id = v_id;
  update public.tasks t set status = 'doing', operator_status = 'running'
    from public.operator_jobs j
   where j.id = v_id and t.id = j.task_id;
  insert into public.company_worker_status(company_id, worker_name, last_seen_at)
  values (p_company_id, coalesce(p_worker_name,'worker'), now())
  on conflict (company_id) do update
    set worker_name = excluded.worker_name, last_seen_at = now();
  return query select * from public.operator_jobs where id = v_id;
end $$;
revoke execute on function public.vo_claim_operator_job(uuid,text)
  from anon, authenticated;
