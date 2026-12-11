-- Virtual Office revisi 1-9 (Martin, 11 Des 2026 malam).
-- Undangan per karyawan: satu link untuk satu baris karyawan, sekali pakai,
-- 1x24 jam. Klik link langsung aktif dan akun Telegram terikat ke
-- data/avatar karyawan itu (employees.member_id), tanpa input kode dan
-- tanpa persetujuan ulang (data karyawan sudah dibuat HO/admin).
-- Aksesoris avatar disimpan per karyawan.

alter table public.invites
  add column if not exists employee_id uuid references public.employees(id) on delete cascade;
create index if not exists invites_employee_idx on public.invites(employee_id)
  where employee_id is not null;

alter table public.employees
  add column if not exists accessory text not null default 'none'
  check (accessory in ('none','topi','kacamata','headphone','mahkota','pita','bintang'));
create index if not exists employees_member_idx on public.employees(member_id)
  where member_id is not null;

create or replace function public.vo_accept_invite(
  p_code_hash text, p_telegram_id bigint, p_username text, p_display_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare inv public.invites; m public.members; emp public.employees;
begin
  select * into inv from public.invites where code_hash = p_code_hash;
  if inv.id is null then raise exception 'INVITE_INVALID_OR_EXPIRED'; end if;

  -- Undangan per karyawan (revisi 4-5).
  if inv.employee_id is not null then
    select * into emp from public.employees
     where id = inv.employee_id and company_id = inv.company_id
       and archived_at is null and is_agent = false;
    if emp.id is null then raise exception 'INVITE_EMPLOYEE_NOT_FOUND'; end if;
    select * into m from public.members
     where company_id = inv.company_id and telegram_id = p_telegram_id;
    -- Sudah terikat ke orang ini: idempoten (Coba Lagi / klik ulang aman).
    if emp.member_id is not null and m.id is not null and emp.member_id = m.id
       and m.status = 'active' then
      return jsonb_build_object('company_id', inv.company_id,
        'member_id', m.id, 'status', m.status,
        'employee_client_key', emp.client_key);
    end if;
    -- Sudah terikat ke orang lain: tolak, undangan tidak ikut terpakai.
    if emp.member_id is not null then
      raise exception 'INVITE_EMPLOYEE_ALREADY_BOUND';
    end if;
    -- Sekali pakai + kedaluwarsa 24 jam, atomik.
    update public.invites set used_at = now(), used_by_telegram_id = p_telegram_id
     where id = inv.id and used_at is null and revoked_at is null
       and expires_at > now()
     returning * into inv;
    if inv.id is null then raise exception 'INVITE_INVALID_OR_EXPIRED'; end if;
    -- Langsung aktif: HO/admin sudah membuat data karyawannya.
    insert into public.members(company_id,telegram_id,telegram_username,display_name,role,status,approved_at)
      values (inv.company_id,p_telegram_id,p_username,
              coalesce(nullif(emp.name,''),p_display_name),'employee','active',now())
    on conflict (company_id,telegram_id) do update
      set telegram_username = excluded.telegram_username,
          status = 'active',
          approved_at = coalesce(public.members.approved_at, now())
    returning * into m;
    update public.employees
       set member_id = m.id,
           presence_status = 'online',
           telegram_username = case when telegram_username = ''
             then coalesce(p_username,'') else telegram_username end
     where id = emp.id;
    insert into public.activity_log(company_id,actor_member_id,action)
      values (inv.company_id,m.id,'invite_employee_bound');
    return jsonb_build_object('company_id',inv.company_id,
      'member_id',m.id,'status',m.status,
      'employee_client_key',emp.client_key);
  end if;

  -- Undangan umum lama: tetap menunggu persetujuan HO/admin (B5 idempoten).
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
grant execute on function public.vo_accept_invite(text,bigint,text,text)
  to service_role;
