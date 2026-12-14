// Batas jawaban AI harian fleksibel per perusahaan (keputusan Martin
// 14 Des 2026): HO/admin mengatur sendiri, awal 100/hari, 0 = tanpa
// batas. Hanya jawaban AI yang memakai API key perusahaan yang dihitung;
// chat antar karyawan manusia dan tes koneksi tidak dihitung.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const html = read('../index.html');
const fn = read('../supabase/functions/virtual-office-api/index.ts');
const mig = read('../supabase/migrations/20261219000000_virtual_office_batas_ai_harian.sql');

// Migrasi: kolom batas per perusahaan (awal 100, 0 sah = tanpa batas),
// tabel hitungan harian, RLS + cabut anon/authenticated.
assert.ok(mig.includes('add column if not exists ai_daily_limit integer not null default 100'),
  'nilai awal batas 100 per hari');
assert.ok(mig.includes('check (ai_daily_limit between 0 and 1000000)'),
  '0 (tanpa batas) diterima, angka negatif ditolak');
assert.ok(mig.includes('create table if not exists public.company_ai_usage'),
  'tabel hitungan harian per perusahaan');
assert.ok(mig.includes('primary key (company_id, usage_date)'),
  'satu baris hitungan per perusahaan per hari');
assert.ok(mig.includes('alter table public.company_ai_usage enable row level security'),
  'RLS aktif di tabel hitungan');
assert.ok(mig.includes('revoke all on public.company_ai_usage from anon, authenticated'),
  'anon/authenticated tidak bisa membaca hitungan langsung');

// Klaim atomik: kunci baris perusahaan, hari menurut zona waktu
// perusahaan, tolak bila hitungan sudah mencapai batas, 0 tidak menolak.
assert.ok(mig.includes('create or replace function public.vo_claim_ai_reply'),
  'RPC klaim jawaban AI');
assert.ok(mig.includes('for update'), 'klaim mengunci baris (atomik)');
assert.ok(mig.includes("now() at time zone coalesce(nullif(tz, ''), 'Asia/Jakarta')"),
  'hari dihitung menurut zona waktu perusahaan');
assert.ok(mig.includes('if lim > 0 and used >= lim then'),
  'batas tercapai ditolak; 0 = tanpa batas tidak pernah menolak');
assert.ok(mig.includes("'notify_admin', do_notify"),
  'tanda beri tahu HO/admin sekali per hari');
assert.ok(mig.includes('create or replace function public.vo_release_ai_reply'),
  'RPC lepas klaim untuk jawaban gagal');
assert.ok(mig.includes('greatest(reply_count - 1, 0)'),
  'jawaban gagal provider tidak ikut terhitung');
assert.ok(mig.includes('revoke execute on function public.vo_claim_ai_reply(uuid)'),
  'RPC klaim tidak bisa dipanggil anon/authenticated');
assert.ok(mig.includes('grant execute on function public.vo_claim_ai_reply(uuid) to service_role'),
  'RPC klaim hanya untuk service role (Edge Function)');

// Server: klaim hanya di jalur jawaban AI (callCompanyAi), bukan chat
// manusia (send_chat) dan bukan tes koneksi (callAiWith langsung).
const callAi = fn.slice(fn.indexOf('async function callCompanyAi'),
  fn.indexOf('async function findAgent'));
assert.ok(callAi.includes('rpc("vo_claim_ai_reply"'), 'klaim sebelum memanggil provider');
assert.ok(callAi.includes('AI_DAILY_LIMIT_REACHED'), 'batas tercapai = error jelas');
assert.ok(callAi.includes('rpc("vo_release_ai_reply"'), 'gagal provider melepas jatah');
assert.ok(callAi.includes('notifyAiLimitAdmins'), 'HO/admin diberi tahu saat batas tercapai');
assert.ok(fn.includes('role=in.(ho,admin)'), 'notifikasi ke HO/admin aktif');
const sendChat = fn.slice(fn.indexOf('case "send_chat"'),
  fn.indexOf('case "update_my_employee"'));
assert.ok(!sendChat.includes('vo_claim_ai_reply'),
  'chat antar karyawan manusia tidak dihitung');
const testAi = fn.slice(fn.indexOf('case "test_ai_settings"'),
  fn.indexOf('case "delete_ai_settings"'));
assert.ok(!testAi.includes('vo_claim_ai_reply'),
  'tes koneksi API key tidak dihitung');

// Server: simpan batas hanya HO/admin, validasi angka, terpisah dari key.
const saveLimit = fn.slice(fn.indexOf('case "save_ai_daily_limit"'),
  fn.indexOf('case "save_drive_link"'));
assert.ok(saveLimit.includes('requireActive(payload.company_id, tid)'), 'pengatur anggota aktif');
assert.ok(saveLimit.includes('if (!isAdmin(me))'), 'hanya HO/admin yang mengatur batas');
assert.ok(saveLimit.includes('Number.isInteger(limit) || limit < 0'),
  'validasi angka bebas termasuk 0');
assert.ok(saveLimit.includes('ai_daily_limit: limit'), 'batas tersimpan per perusahaan');
assert.ok(!saveLimit.includes('company_ai_secrets'),
  'mengubah batas tidak menyentuh API key');

// Server: state perusahaan membawa batas + pemakaian hari ini, chat agent
// mengembalikan pemakaian terbaru, tugas agent menampilkan pesan jelas.
assert.ok(fn.includes('daily_limit: company.ai_daily_limit ?? 100'),
  'state membawa batas perusahaan');
assert.ok(fn.includes('used_today: aiUsageRows[0]?.reply_count ?? 0'),
  'state membawa pemakaian hari ini');
assert.ok(fn.includes('ai_usage: { daily_limit: usage.limit'),
  'chat agent mengembalikan pemakaian terbaru');
assert.ok(fn.includes('aiLimitMessage(raw.split(":")[1]'),
  'run_error tugas agent berupa pesan jelas, bukan kode');

// UI: kolom batas + tombol simpan di Pengaturan HO/admin, catatan bahwa
// chat manusia tidak dihitung dan 0 = tanpa batas, pemakaian hari ini.
assert.ok(html.includes('id="ai-daily-limit"'), 'kolom batas jawaban AI');
assert.ok(html.includes('id="btn-ai-limit-save"'), 'tombol simpan batas');
assert.ok(html.includes("api('save_ai_daily_limit'"), 'UI memanggil save_ai_daily_limit');
assert.ok(html.includes('Chat antar karyawan manusia tidak dihitung'),
  'penjelasan chat manusia tidak dihitung');
assert.ok(html.includes('Isi 0 untuk tanpa batas'), 'penjelasan 0 = tanpa batas');
assert.ok(html.includes('Jawaban AI hari ini:'), 'pemakaian hari ini tampil');
assert.ok(html.includes('AI_DAILY_LIMIT_REACHED'),
  'pesan batas tercapai diterjemahkan jelas di UI');
assert.ok(html.includes('Karyawan AI berhenti menjawab sampai besok'),
  'pesan jelas AI berhenti sampai besok');

console.log('batas-ai-harian.test.mjs: semua pengujian lulus');
