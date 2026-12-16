-- Virtual Office — grup chat beberapa agent AI di Ruang Rapat
-- (keputusan Martin, 16 Des 2026). Ruang meeting yang sudah ada mendapat
-- pilihan ketiga selain Zoom dan grup Telegram/WA: ngobrol dengan
-- beberapa agent dalam satu grup chat. Tidak ada ruang baru.
--
-- Satu putaran (round_id) dimulai satu pesan manusia; tiap karyawan AI
-- perusahaan menjawab paling banyak sekali per putaran (ditegakkan di
-- Edge Function), berurutan, dan bisa menanggapi jawaban agent lain di
-- putaran yang sama. Jawaban agent memakai API key perusahaan yang sama
-- lewat callCompanyAi, jadi batas jawaban AI harian perusahaan tetap
-- berlaku dan terhitung per jawaban agent.
--
-- Riwayat tersimpan per perusahaan; hanya anggota aktif yang bisa
-- membaca/mengirim (dicek di Edge Function setelah validasi initData
-- Telegram). Akses hanya lewat Edge Function (service role): RLS aktif,
-- anon/authenticated tanpa policy baca langsung.
create table if not exists public.meeting_group_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  round_id uuid not null,
  sender_kind text not null check (sender_kind in ('human', 'agent')),
  member_id uuid references public.members(id) on delete set null,
  sender_name text not null check (char_length(sender_name) between 1 and 80),
  sender_role text not null default '' check (char_length(sender_role) <= 80),
  sender_client_key text not null default ''
    check (sender_client_key ~ '^[A-Za-z0-9_-]{0,80}$'),
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists meeting_group_messages_company_created_idx
  on public.meeting_group_messages(company_id, created_at desc);
create index if not exists meeting_group_messages_company_round_idx
  on public.meeting_group_messages(company_id, round_id, created_at asc);

alter table public.meeting_group_messages enable row level security;
revoke all on public.meeting_group_messages from anon, authenticated;
grant all privileges on public.meeting_group_messages to service_role;
