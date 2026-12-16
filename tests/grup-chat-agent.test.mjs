// Grup chat beberapa agent AI di Ruang Rapat (keputusan Martin,
// 16 Des 2026): pilihan ketiga ruang meeting selain Zoom dan grup
// Telegram/WA, tanpa ruang baru. Satu pesan manusia = satu putaran,
// tiap karyawan AI menjawab sekali bergantian dan bisa menanggapi
// rekan agent lain di putaran yang sama. Satu API key perusahaan
// dipakai bersama lewat callCompanyAi (batas jawaban AI harian tetap
// terhitung). Riwayat per perusahaan, hanya anggota aktif.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const html = read('../index.html');
const fn = read('../supabase/functions/virtual-office-api/index.ts');
const mig = read('../supabase/migrations/20261220000000_virtual_office_grup_chat_agent.sql');

// Migrasi: tabel riwayat grup per perusahaan, putaran, jenis pengirim,
// RLS aktif dan anon/authenticated dicabut (hanya Edge Function).
assert.ok(mig.includes('create table if not exists public.meeting_group_messages'),
  'tabel riwayat grup chat agent');
assert.ok(mig.includes('company_id uuid not null references public.companies(id) on delete cascade'),
  'riwayat terikat perusahaan (data antarperusahaan terpisah)');
assert.ok(mig.includes('round_id uuid not null'), 'satu putaran per pesan manusia');
assert.ok(mig.includes("sender_kind in ('human', 'agent')"),
  'pengirim manusia atau agent');
assert.ok(mig.includes('meeting_group_messages_company_created_idx'),
  'indeks riwayat per perusahaan');
assert.ok(mig.includes('meeting_group_messages_company_round_idx'),
  'indeks putaran per perusahaan');
assert.ok(mig.includes('alter table public.meeting_group_messages enable row level security'),
  'RLS aktif');
assert.ok(mig.includes('revoke all on public.meeting_group_messages from anon, authenticated'),
  'anon/authenticated tidak bisa membaca riwayat langsung');
assert.ok(mig.includes('grant all privileges on public.meeting_group_messages to service_role'),
  'hanya service role (Edge Function) yang mengakses');

// Server: tiga aksi grup, semuanya mewajibkan anggota aktif perusahaan.
for (const action of ['list_meeting_group', 'start_meeting_group_round',
    'meeting_group_agent_reply']) {
  const start = fn.indexOf(`case "${action}"`);
  assert.ok(start > 0, `aksi ${action} ada`);
  const slice = fn.slice(start, start + 400);
  assert.ok(slice.includes('requireActive(payload.company_id, tid)'),
    `${action} hanya untuk anggota aktif perusahaan ini`);
}

// Mulai putaran: pesan manusia tersimpan, notice jelas bila belum ada
// karyawan AI / API key (bukan error mentah), nama pengirim dari server.
const startRound = fn.slice(fn.indexOf('case "start_meeting_group_round"'),
  fn.indexOf('case "meeting_group_agent_reply"'));
assert.ok(startRound.includes('round_id: crypto.randomUUID()'),
  'putaran baru dibuat server');
assert.ok(startRound.includes('notice: !agents.length ? "no_agents"'),
  'belum ada karyawan AI = notice jelas');
assert.ok(startRound.includes(': !configured ? "no_key" : null'),
  'belum ada API key = notice jelas');
assert.ok(startRound.includes('boundEmp?.name || me.display_name'),
  'nama pengirim manusia dari data server, tidak bisa dipalsukan klien');

// Jawaban agent: hanya pemulai putaran, tiap agent sekali per putaran,
// konteks memuat jawaban rekan agent, lewat callCompanyAi (batas harian
// terhitung), hasil tersimpan dengan nama + peran agent.
const reply = fn.slice(fn.indexOf('case "meeting_group_agent_reply"'),
  fn.indexOf('case "save_agent"'));
assert.ok(reply.includes('starter.member_id !== me.id'),
  'hanya pemulai putaran yang bisa meminta jawaban agent');
assert.ok(reply.includes('GROUP_AGENT_ALREADY_REPLIED'),
  'tiap agent paling banyak sekali per putaran (kuota tidak habis sekali jalan)');
assert.ok(reply.includes('Transkrip grup chat terakhir'),
  'konteks transkrip grup untuk agent');
assert.ok(reply.includes('tanggapi') && reply.includes('sebut nama mereka'),
  'agent diarahkan menanggapi rekan agent lain di putaran yang sama');
assert.ok(reply.includes('await callCompanyAi(payload.company_id'),
  'jawaban grup memakai API key perusahaan yang sama + batas harian terhitung');
assert.ok(reply.includes('sender_kind: "agent"') &&
  reply.includes('sender_role: String(agent.role_title'),
  'jawaban tersimpan dengan nama dan peran agent');
assert.ok(!reply.includes('api_key') && !startRound.includes('api_key_ciphertext'),
  'kunci API tidak pernah tampil ke klien lewat grup chat');

// Agent grup = karyawan AI aktif perusahaan ini saja.
const groupAgents = fn.slice(fn.indexOf('async function groupAgents'),
  fn.indexOf('const groupAgentOut'));
assert.ok(groupAgents.includes('is_agent=eq.true&archived_at=is.null'),
  'peserta grup hanya karyawan AI aktif');
assert.ok(groupAgents.includes('company_id=eq.${companyId}'),
  'peserta grup hanya dari perusahaan ini');

// Cadangan data ikut membawa riwayat grup (tanpa kunci API).
assert.ok(fn.includes('"meeting_group_messages"]'),
  'riwayat grup ikut cadangan data perusahaan');

// Frontend: tiga pilihan berurutan Zoom, grup WA, grup Telegram, lalu
// grup chat agent; panel grup dengan log, indikator mengetik, tombol
// berhenti; penjelasan jelas bila belum ada agent/API key.
const rapat = html.slice(html.indexOf('id="page-rapat"'),
  html.indexOf('id="page-tugas"'));
const order = ['meeting-zoom-link', 'meeting-whatsapp-link',
  'meeting-telegram-link', 'meeting-group-open']
  .map((id) => rapat.indexOf(id));
assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])),
  'urutan pilihan: Zoom, grup WhatsApp, grup Telegram, grup chat agent');
assert.ok(rapat.includes('Grup Chat Agent AI'), 'pilihan grup chat agent tampil');
assert.ok(rapat.includes('id="meeting-group-log"'), 'log grup chat ada');
assert.ok(rapat.includes('id="meeting-group-typing"'),
  'indikator agent sedang berpikir ada');
assert.ok(rapat.includes('id="meeting-group-stop"'), 'tombol berhenti ada');
assert.ok(html.includes('sedang berpikir…'), 'teks indikator mengetik per agent');
assert.ok(html.includes('Belum ada karyawan AI di perusahaan ini'),
  'penjelasan jelas bila belum ada karyawan AI');
assert.ok(html.includes('API key AI belum terpasang, jadi agent belum bisa menjawab'),
  'penjelasan jelas bila belum ada API key');
assert.ok(html.includes("api('start_meeting_group_round'"),
  'frontend memulai putaran ke server');
assert.ok(html.includes("api('meeting_group_agent_reply'"),
  'frontend meminta jawaban agent satu per satu berurutan');
assert.ok(html.includes('if(meetingGroup.stop)break;'),
  'tombol berhenti menghentikan agent berikutnya');
assert.ok(html.includes("api('list_meeting_group'"),
  'riwayat grup dimuat dari server perusahaan');
assert.ok(html.includes('Batas jawaban AI'),
  'batas harian tercapai menghentikan putaran dengan pesan jelas');

console.log('grup-chat-agent: semua lulus');
