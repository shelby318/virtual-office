-- Virtual Office — perbaikan bug berat B1 dan B5 (audit Claude 11 Des 2026).
-- Jalankan SETELAH migration 20261214 (Ruang Rapat), sebelum/segera bersama
-- deploy Edge Function baru. Tidak mengubah migration lama.

-- B1: trigger batas gratis tidak boleh menghitung baris yang sudah ada.
-- Upsert (INSERT ... ON CONFLICT DO UPDATE) pada karyawan/agent lama saat
-- kuota penuh (10 manusia / 2 agent) sebelumnya gagal FREE_LIMIT_* karena
-- trigger BEFORE INSERT menghitung baris itu sendiri (id usulan acak).
-- Sekarang: bila client_key yang sama sudah ada sebagai baris aktif dengan
-- jenis yang sama, itu pembaruan, bukan penambahan — lolos. Baris arsip yang
-- dihidupkan lagi atau ganti jenis manusia<->agent tetap dihitung kuotanya.
create or replace function public.vo_free_limit() returns trigger
language plpgsql as $$
declare
  n int;
  existing public.employees;
begin
  if new.archived_at is not null then return new; end if;
  -- Pembaruan biasa tanpa perubahan kuota: lolos.
  if tg_op = 'UPDATE'
     and old.archived_at is null
     and old.is_agent = new.is_agent
     and old.company_id = new.company_id then
    return new;
  end if;
  -- Jalur upsert: baris dengan (company_id, client_key) sama sudah ada.
  select * into existing from public.employees
   where company_id = new.company_id and client_key = new.client_key;
  if existing.id is not null
     and existing.archived_at is null
     and existing.is_agent = new.is_agent then
    return new;
  end if;
  select count(*) into n from public.employees
   where company_id = new.company_id and archived_at is null
     and is_agent = new.is_agent
     and id <> coalesce(existing.id, new.id);
  if new.is_agent and n >= 2 then raise exception 'FREE_LIMIT_AGENTS'; end if;
  if not new.is_agent and n >= 10 then raise exception 'FREE_LIMIT_EMPLOYEES'; end if;
  return new;
end $$;
drop trigger if exists employees_free_limit on public.employees;
create trigger employees_free_limit
  before insert or update of is_agent, archived_at, company_id
  on public.employees for each row execute function public.vo_free_limit();

-- B5: penerimaan undangan idempoten. Pengguna yang sudah pending/active di
-- perusahaan tujuan undangan (mis. menekan Coba Lagi dengan kode yang sama)
-- dianggap sukses, bukan INVITE_INVALID_OR_EXPIRED. Anggota archived tetap
-- wajib undangan baru yang valid dan belum terpakai.
create or replace function public.vo_accept_invite(
  p_code_hash text, p_telegram_id bigint, p_username text, p_display_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare inv public.invites; m public.members;
begin
  select * into inv from public.invites where code_hash = p_code_hash;
  if inv.id is null then raise exception 'INVITE_INVALID_OR_EXPIRED'; end if;
  select * into m from public.members
   where company_id = inv.company_id and telegram_id = p_telegram_id;
  if m.id is not null and m.status in ('pending', 'active') then
    return jsonb_build_object('company_id', inv.company_id,
      'member_id', m.id, 'status', m.status);
  end if;
  update public.invites set used_at = now(), used_by_telegram_id = p_telegram_id
   where id = inv.id and used_at is null and revoked_at is null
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
revoke execute on function public.vo_accept_invite(text,bigint,text,text)
  from anon, authenticated;
