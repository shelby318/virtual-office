-- Virtual Office — batas jawaban AI harian fleksibel per perusahaan
-- (keputusan Martin, 14 Des 2026). Selama API gratis tidak ada masalah
-- biaya, jadi batasnya diatur HO/admin perusahaan masing-masing, bukan
-- angka mati dari sistem. Nilai awal 100 jawaban AI per hari; HO/admin
-- boleh mengubah kapan saja, termasuk 0 = tanpa batas.
--
-- Yang dihitung HANYA jawaban karyawan AI/Asisten AI yang memakai API key
-- perusahaan (chat_agent + tugas agent manual/terjadwal lewat
-- callCompanyAi). Chat antar karyawan manusia (chat_messages) dan tes
-- koneksi API key TIDAK dihitung. Pemeriksaan + penambahan hitungan
-- atomik di vo_claim_ai_reply agar panggilan bersamaan tidak bisa
-- melewati batas; jawaban yang gagal dari provider dilepas lagi lewat
-- vo_release_ai_reply supaya tidak ikut terhitung.
-- Hari dihitung menurut zona waktu perusahaan (companies.timezone).

alter table public.companies
  add column if not exists ai_daily_limit integer not null default 100
    check (ai_daily_limit between 0 and 1000000);

create table if not exists public.company_ai_usage (
  company_id uuid not null references public.companies(id) on delete cascade,
  usage_date date not null,
  reply_count integer not null default 0 check (reply_count >= 0),
  limit_notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, usage_date)
);

alter table public.company_ai_usage enable row level security;
revoke all on public.company_ai_usage from anon, authenticated;
grant all privileges on public.company_ai_usage to service_role;

-- Klaim satu jawaban AI hari ini (zona waktu perusahaan).
-- Mengembalikan jsonb: allowed, limit (0 = tanpa batas), used (hitungan
-- setelah klaim, atau hitungan saat ini bila ditolak), usage_date, dan
-- notify_admin=true hanya sekali per hari saat batas pertama tercapai
-- (jawaban terakhir yang diizinkan atau percobaan pertama yang ditolak),
-- supaya Edge Function memberi tahu HO/admin tanpa spam.
create or replace function public.vo_claim_ai_reply(p_company_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  lim integer;
  tz text;
  d date;
  used integer;
  notified timestamptz;
  do_notify boolean := false;
begin
  -- Kunci baris perusahaan: klaim bersamaan untuk perusahaan yang sama
  -- antre di sini, jadi hitungan tidak bisa balapan melewati batas.
  select ai_daily_limit, timezone into lim, tz
    from public.companies where id = p_company_id for update;
  if not found then raise exception 'COMPANY_NOT_FOUND'; end if;
  begin
    d := (now() at time zone coalesce(nullif(tz, ''), 'Asia/Jakarta'))::date;
  exception when invalid_parameter_value then
    d := (now() at time zone 'Asia/Jakarta')::date;
  end;

  insert into public.company_ai_usage(company_id, usage_date)
    values (p_company_id, d)
    on conflict (company_id, usage_date) do nothing;
  select reply_count, limit_notified_at into used, notified
    from public.company_ai_usage
   where company_id = p_company_id and usage_date = d for update;

  if lim > 0 and used >= lim then
    if notified is null then
      update public.company_ai_usage set limit_notified_at = now(),
        updated_at = now()
       where company_id = p_company_id and usage_date = d;
      do_notify := true;
    end if;
    return jsonb_build_object('allowed', false, 'limit', lim, 'used', used,
      'usage_date', d, 'notify_admin', do_notify);
  end if;

  used := used + 1;
  if lim > 0 and used >= lim and notified is null then
    do_notify := true;
    update public.company_ai_usage
       set reply_count = used, limit_notified_at = now(), updated_at = now()
     where company_id = p_company_id and usage_date = d;
  else
    update public.company_ai_usage
       set reply_count = used, updated_at = now()
     where company_id = p_company_id and usage_date = d;
  end if;
  return jsonb_build_object('allowed', true, 'limit', lim, 'used', used,
    'usage_date', d, 'notify_admin', do_notify);
end $$;

-- Lepas klaim bila provider AI gagal menjawab: yang dihitung hanya
-- jawaban yang benar-benar terkirim. Bila hitungan turun di bawah batas,
-- tanda notifikasi dibersihkan agar pencapaian berikutnya memberi tahu lagi.
create or replace function public.vo_release_ai_reply(
  p_company_id uuid, p_usage_date date)
returns void language plpgsql security definer set search_path = public as $$
declare lim integer;
begin
  select ai_daily_limit into lim from public.companies where id = p_company_id;
  update public.company_ai_usage
     set reply_count = greatest(reply_count - 1, 0),
         limit_notified_at = case
           when lim is not null and lim > 0
                and greatest(reply_count - 1, 0) < lim then null
           else limit_notified_at end,
         updated_at = now()
   where company_id = p_company_id and usage_date = p_usage_date;
end $$;

revoke execute on function public.vo_claim_ai_reply(uuid)
  from anon, authenticated;
revoke execute on function public.vo_release_ai_reply(uuid, date)
  from anon, authenticated;
grant execute on function public.vo_claim_ai_reply(uuid) to service_role;
grant execute on function public.vo_release_ai_reply(uuid, date) to service_role;
