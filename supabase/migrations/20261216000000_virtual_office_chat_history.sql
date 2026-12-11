-- Virtual Office: riwayat chat umum tersimpan di server.
-- Akses hanya lewat Edge Function virtual-office-api (service role) setelah
-- validasi Telegram initData + keanggotaan aktif. RLS aktif, anon/authenticated
-- tanpa policy baca langsung.
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  sender_name text not null check (char_length(sender_name) between 1 and 80),
  sender_client_key text not null default '' check (sender_client_key ~ '^[A-Za-z0-9_-]{0,80}$'),
  mention_client_key text not null default '' check (mention_client_key ~ '^[A-Za-z0-9_-]{0,80}$'),
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_company_created_idx
  on public.chat_messages(company_id, created_at desc);

alter table public.chat_messages enable row level security;
revoke all on public.chat_messages from anon, authenticated;
grant all privileges on public.chat_messages to service_role;
