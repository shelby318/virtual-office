// Uji catatan absensi + riwayat chat (11 Des 2026).
// Statis: memastikan action server, migration, tab, dan escape tidak hilang.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const html = read('../index.html');
const fn = read('../supabase/functions/virtual-office-api/index.ts');
const mig = read(
  '../supabase/migrations/20261216000000_virtual_office_chat_history.sql');

// Migration tabel chat: RLS, anon ditolak, batas isi.
assert.ok(mig.includes('create table if not exists public.chat_messages'));
assert.ok(mig.includes('enable row level security'));
assert.ok(mig.includes('revoke all on public.chat_messages from anon, authenticated'));
assert.ok(mig.includes('char_length(body) between 1 and 500'));

// Backend: tiga action baru, semua wajib anggota aktif.
for (const action of ['list_attendance', 'list_chat', 'send_chat'])
  assert.ok(fn.includes(`case "${action}"`), `action ${action} ada`);
assert.ok((fn.match(/requireActive\(payload\.company_id, tid\)/g) || []).length >= 3);
assert.ok(fn.includes('chat_messages: [...chatRows].reverse()'),
  'riwayat chat ikut bootstrap, urut lama ke baru');
assert.ok(fn.includes('.slice(0, 500)'), 'isi chat dibatasi server');
assert.ok(fn.includes('me.display_name'), 'nama pengirim dari server');
assert.ok(fn.includes('boundEmp?.client_key'), 'identitas chat dari avatar terikat (revisi 6)');
assert.ok(fn.includes('work_date=gte.'), 'absensi difilter rentang tanggal');

// Frontend: tab + halaman absensi, riwayat chat dengan waktu, semua esc().
assert.ok(html.includes('data-tab="absensi"'));
assert.ok(html.includes('id="page-absensi"'));
assert.ok(html.includes('Catatan Absensi Karyawan'));
assert.ok(html.includes("api('list_attendance'"));
assert.ok(html.includes("api('send_chat'"));
assert.ok(html.includes("api('list_chat'"));
assert.ok(html.includes('esc(m.from)') && html.includes('esc(m.text)'),
  'chat ter-escape (anti XSS)');
assert.ok(html.includes('esc(r.name)'), 'nama absensi ter-escape');
assert.ok(html.includes('fmtWhen(m.at)'), 'waktu pesan tampil');
assert.ok(html.includes('const mine=myEmployee()'),
  'mode server pengirim avatar terikat sendiri');
const unescaped = html.match(/data-[a-z-]+="\$\{(?!esc\()[^}]+\}"/g) || [];
assert.deepEqual(unescaped, [], 'tidak ada data-* tanpa esc()');

console.log('absensi-chat.test.mjs OK');
