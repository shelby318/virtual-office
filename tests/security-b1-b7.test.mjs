// Uji perbaikan bug berat B1-B7 (audit Claude 11 Des 2026).
// Logika murni diuji langsung; frontend/backend/SQL diuji statis agar
// perbaikan tidak hilang diam-diam. Uji browser/Supabase asli tetap perlu
// dilakukan terpisah dan tidak diklaim di sini.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isValidClientKey, missingKnown, inviteAcceptOutcome, INVITE_TTL_MS,
} from '../lib/stage2-logic.mjs';
import { resolveProvider, aiHostAllowed } from '../lib/stage3-logic.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const html = read('../index.html');
const fn = read('../supabase/functions/virtual-office-api/index.ts');
const mig = read(
  '../supabase/migrations/20261215000000_virtual_office_fix_b1_b5.sql');

// B2: pola client_key menolak payload XSS dan pemisah filter PostgREST,
// menerima semua kunci sah aplikasi.
for (const bad of ['x" onmouseover="alert(1)', 'a,b', 'a)b', 'a b', '',
  'a'.repeat(81), "a'b", 'a/b', 'a&b', 'a#b'])
  assert.equal(isValidClientKey(bad), false, `tolak ${bad}`);
for (const good of ['ho', 'meeting', 'emp-123e4567-e89b-12d3-a456-426614174000',
  'agent-abc1234', 'sched-123e4567-e89b-12d3-a456-426614174000-1765432100000',
  'op-ab12cd34', 'x1y2z3a'])
  assert.equal(isValidClientKey(good), true, `terima ${good}`);
// Semua atribut data-* di frontend ter-escape.
const unescaped = html.match(/data-[a-z-]+="\$\{(?!esc\()[^}]+\}"/g) || [];
assert.deepEqual(unescaped, [], 'tidak ada data-* tanpa esc()');
assert.ok(fn.includes('CLIENT_KEY_RE'), 'server memvalidasi client_key');
assert.ok((fn.match(/validClientKey\(/g) || []).length >= 6,
  'validasi dipakai di sync/agent/tugas/operator');

// B3: hanya record dikenal yang hilang yang boleh dihapus.
assert.deepEqual(missingKnown(['t1', 't2', 't3'], ['t1', 't3']), ['t2']);
assert.deepEqual(missingKnown(['t1'], ['t1', 'baru-dari-orang-lain']), [],
  'record orang lain yang belum dikenal tidak dihapus');
assert.deepEqual(missingKnown(undefined, []), [],
  'klien lama tanpa known tidak menghapus apa pun');
assert.deepEqual(missingKnown(['x" jahat', 't1'], []), ['t1'],
  'kunci tidak valid dibuang dari daftar hapus');
assert.ok(!fn.includes('client_key=not.in.'), 'hapus massal not.in sudah hilang');
assert.ok(fn.includes('payload.known?.tasks'), 'server memakai daftar known');
assert.ok(html.includes('known:knownServerIds'), 'klien mengirim daftar known');

// B4: Reset/Impor mati di mode server (sembunyi + penjaga handler).
assert.ok(html.includes("$('btn-reset').classList.toggle('hidden',serverMode)"));
assert.ok(html.includes("$('btn-import').classList.toggle('hidden',serverMode)"));
assert.ok((html.match(/dimatikan di mode server/g) || []).length >= 3);

// B5: undangan idempoten untuk pending/active, archived tetap wajib valid.
const now = Date.parse('2026-12-11T12:00:00Z');
const used = { expires_at: new Date(now + INVITE_TTL_MS).toISOString(),
  used_at: new Date(now).toISOString(), revoked_at: null };
assert.equal(inviteAcceptOutcome({ status: 'pending' }, used, now).ok, true);
assert.equal(inviteAcceptOutcome({ status: 'active' }, used, now).ok, true);
assert.equal(inviteAcceptOutcome({ status: 'archived' }, used, now).ok, false);
assert.equal(inviteAcceptOutcome(null, used, now).ok, false);
assert.ok(mig.includes("m.status in ('pending', 'active')"),
  'SQL vo_accept_invite idempoten');
assert.ok(html.includes('inviteStartConsumed'),
  'klien tidak mengirim ulang undangan start_param');
assert.ok(fn.includes('RPC idempoten untuk orang yang sama (B5)'),
  'bootstrap undangan idempoten, termasuk ikatan per karyawan');

// B6: daftar putih host AI.
for (const good of ['api.openai.com', 'api.anthropic.com', 'api.groq.com',
  'openrouter.ai', 'generativelanguage.googleapis.com', 'api.deepseek.com',
  'api.x.ai', 'api.mistral.ai', 'api.together.xyz', 'api.fireworks.ai',
  'perusahaan.openai.azure.com'])
  assert.equal(aiHostAllowed(good), true, `izinkan ${good}`);
for (const bad of ['jahat.example.com', 'api.openai.com.jahat.example.com',
  'localhost', '127.0.0.1', '10.0.0.5', '192.168.1.1', 'server.local',
  'metadata.internal', '[::1]'])
  assert.equal(aiHostAllowed(bad), false, `tolak ${bad}`);
assert.throws(() => resolveProvider('custom', 'https://jahat.example.com/v1'),
  /BASE_URL_NOT_ALLOWED/);
assert.equal(resolveProvider('custom', 'https://api.anthropic.com/v1').baseUrl,
  'https://api.anthropic.com/v1');
assert.ok(fn.includes('AI_ALLOWED_HOSTS'), 'server memakai daftar putih');
assert.ok(fn.includes('existing.base_url !== baseUrl'),
  'ganti tujuan wajib masukkan ulang kunci');

// B1: migration trigger mengenali baris yang sudah ada (jalur upsert).
assert.ok(mig.includes('where company_id = new.company_id and client_key = new.client_key'),
  'trigger memeriksa baris lama berdasarkan client_key');
assert.ok(mig.includes("tg_op = 'UPDATE'"), 'trigger meloloskan update biasa');
assert.ok(mig.includes('FREE_LIMIT_EMPLOYEES') && mig.includes('FREE_LIMIT_AGENTS'),
  'batas gratis tetap ditegakkan untuk baris baru');

// B7: fallback WebGL — renderer dibungkus try/catch, UI lain tetap jalan.
assert.ok(html.includes('let renderer=null, webglOk=true;'));
assert.ok(html.includes('Tampilan 3D tidak tersedia di perangkat ini.'));
assert.ok(html.includes('if(!webglOk)return;'), 'buildOffice/animate berhenti aman');
assert.ok(!/const renderer=new THREE\.WebGLRenderer/.test(html),
  'renderer tidak lagi dibuat tanpa penjaga');

console.log('security-b1-b7.test.mjs: semua pengujian lulus');
