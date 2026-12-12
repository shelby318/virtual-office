-- Virtual Office — karyawan fleksibel manusia/AI (Martin, 12 Des 2026).
-- Update dari versi lama, bukan buat ulang: tidak ada tabel/kolom baru dan
-- tidak ada data yang diubah/dihapus. Karyawan AI memakai baris employees
-- yang sama (is_agent, agent_kind, agent_instructions, division_id), jadi
-- avatar AI bisa tinggal di divisi kerja mana pun dan memakai papan tugas
-- yang sama. API key tetap satu per perusahaan (company_ai_secrets).
--
-- Batas baru: TOTAL karyawan aktif maks 12, campurannya bebas
-- (mis. 12 manusia, 6 manusia + 6 AI, atau 12 AI). Angka 12 dipilih agar
-- perusahaan lama yang sudah memakai batas lama penuh (10 manusia + 2 agent
-- = 12) tidak ada yang tiba-tiba melanggar batas.
create or replace function public.vo_free_limit() returns trigger
language plpgsql as $$
declare
  n int;
  existing public.employees;
begin
  if new.archived_at is not null then return new; end if;
  -- Pembaruan karyawan aktif di perusahaan yang sama tidak menambah jumlah,
  -- termasuk ganti divisi/peran/instruksi: selalu lolos (perbaikan B1).
  if tg_op = 'UPDATE'
     and old.archived_at is null
     and old.company_id = new.company_id then
    return new;
  end if;
  -- Jalur upsert: baris aktif dengan (company_id, client_key) sama sudah ada,
  -- itu pembaruan, bukan karyawan baru.
  select * into existing from public.employees
   where company_id = new.company_id and client_key = new.client_key;
  if existing.id is not null and existing.archived_at is null then
    return new;
  end if;
  -- Karyawan baru / baris arsip yang dihidupkan lagi: hitung total aktif
  -- manusia + AI di perusahaan ini.
  select count(*) into n from public.employees
   where company_id = new.company_id and archived_at is null
     and id <> coalesce(existing.id, new.id);
  if n >= 12 then raise exception 'FREE_LIMIT_EMPLOYEES'; end if;
  return new;
end $$;
drop trigger if exists employees_free_limit on public.employees;
create trigger employees_free_limit
  before insert or update of is_agent, archived_at, company_id
  on public.employees for each row execute function public.vo_free_limit();
