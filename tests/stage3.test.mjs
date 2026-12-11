import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveProvider, canManageAi, aiSettingsStatus, sanitizeForClient,
  checkAgentLimit, nextRunAt, dueSchedules, runAgentTask, validateDriveUrl,
} from '../lib/stage3-logic.mjs';

const SECRET = 'sk-contoh-rahasia-jangan-bocor';

// Provider bawaan + custom OpenAI-compatible.
assert.equal(resolveProvider('groq').baseUrl, 'https://api.groq.com/openai/v1');
assert.equal(resolveProvider('openrouter').baseUrl, 'https://openrouter.ai/api/v1');
assert.equal(resolveProvider('custom', 'https://api.openai.com/v1/').baseUrl,
  'https://api.openai.com/v1');
assert.throws(() => resolveProvider('custom', 'http://api.openai.com/v1'));
assert.throws(() => resolveProvider('custom', `https://api.openai.com/v1?key=${SECRET}`));
// B6: host tak dikenal / privat / peniru ditolak.
assert.throws(() => resolveProvider('custom', 'https://ai.contoh.com/v1'),
  /BASE_URL_NOT_ALLOWED/);
assert.throws(() => resolveProvider('custom', 'https://api.openai.com.jahat.example/v1'),
  /BASE_URL_NOT_ALLOWED/);
assert.throws(() => resolveProvider('custom', 'https://127.0.0.1/v1'),
  /BASE_URL_NOT_ALLOWED/);
assert.throws(() => resolveProvider('custom', 'https://localhost/v1'),
  /BASE_URL_NOT_ALLOWED/);
assert.throws(() => resolveProvider('tidak-ada'));

// Hanya HO/admin aktif yang boleh mengatur key/jadwal/Drive.
assert.equal(canManageAi({ role: 'ho', status: 'active' }), true);
assert.equal(canManageAi({ role: 'admin', status: 'active' }), true);
assert.equal(canManageAi({ role: 'employee', status: 'active' }), false);
assert.equal(canManageAi({ role: 'admin', status: 'pending' }), false);
assert.equal(canManageAi(null), false);

// Status ke frontend tidak pernah berisi key/ciphertext.
const status = aiSettingsStatus({ provider: 'groq', model: 'm1',
  api_key_ciphertext: SECRET, api_key: SECRET });
assert.deepEqual(status, { configured: true, provider: 'groq', model: 'm1' });
assert.ok(!JSON.stringify(status).includes(SECRET));
assert.deepEqual(aiSettingsStatus(null),
  { configured: false, provider: '', model: '' });

// Sanitasi localStorage/ekspor: field rahasia dibuang rekursif.
const dirty = { company: 'X', api_key: SECRET,
  nested: { apiKey: SECRET, token: SECRET, aman: 'tetap' },
  list: [{ secret: SECRET, nama: 'Nara' }] };
const clean = sanitizeForClient(dirty);
assert.ok(!JSON.stringify(clean).includes(SECRET));
assert.equal(clean.nested.aman, 'tetap');
assert.equal(clean.list[0].nama, 'Nara');

// Batas gratis agent maks 2.
const emps = [
  { id: 'h1', is_agent: false },
  { id: 'a1', is_agent: true }, { id: 'a2', is_agent: true },
];
assert.equal(checkAgentLimit(emps, { id: 'a3', is_agent: true }), false);
assert.equal(checkAgentLimit(emps.slice(0, 2), { id: 'a2', is_agent: true }), true);
assert.equal(checkAgentLimit(emps, { id: 'a1', is_agent: true }), true); // edit agent lama

// Jadwal: interval dan harian (WIB = UTC+7).
const from = Date.parse('2026-12-11T00:00:00Z'); // 07.00 WIB
assert.equal(nextRunAt({ frequency: 'interval', interval_hours: 6 }, from),
  '2026-12-11T06:00:00.000Z');
assert.equal(nextRunAt({ frequency: 'daily', daily_time: '09:00' }, from, 420),
  '2026-12-11T02:00:00.000Z');
assert.equal(nextRunAt({ frequency: 'daily', daily_time: '06:00' }, from, 420),
  '2026-12-11T23:00:00.000Z');
const schedules = [
  { id: 1, enabled: true, next_run_at: '2026-12-10T23:00:00Z' },
  { id: 2, enabled: true, next_run_at: '2026-12-11T01:00:00Z' },
  { id: 3, enabled: false, next_run_at: '2026-12-10T23:00:00Z' },
];
assert.deepEqual(dueSchedules(schedules, from).map((s) => s.id), [1]);

// Tugas agent selesai dengan respons mock; hasil masuk papan tugas.
const done = await runAgentTask(
  { id: 't1', title: 'Buat draf pengumuman', status: 'todo' },
  { name: 'Nara', instructions: 'Jawab ringkas.' },
  async (messages) => `[mock] ${messages.at(-1).content} — selesai`);
assert.equal(done.status, 'done');
assert.match(done.result, /\[mock\] Buat draf pengumuman/);
const failed = await runAgentTask(
  { id: 't2', title: 'Tugas gagal', status: 'todo' }, { name: 'Nara' },
  async () => { throw new Error('AI_NOT_CONFIGURED'); });
assert.equal(failed.status, 'todo');
assert.equal(failed.run_error, 'AI_NOT_CONFIGURED');

// Link Drive hanya domain Google.
assert.equal(validateDriveUrl(''), '');
assert.match(validateDriveUrl('https://drive.google.com/drive/folders/abc'),
  /^https:\/\/drive\.google\.com\//);
assert.throws(() => validateDriveUrl('https://jahat.example.com/drive'));

// Pemeriksaan statis: key tidak masuk state/localStorage/ekspor frontend,
// dan Edge Function tidak mengembalikan key/ciphertext ke frontend.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.ok(html.includes("localStorage.setItem(KEY,JSON.stringify(sanitizeForClient(S)))"));
assert.ok(html.includes('JSON.stringify(sanitizeForClient(S),null,2)'));
assert.ok(html.includes("keyInput.value=''"), 'input key dikosongkan setelah simpan/tes');
assert.ok(!/S\.(apiKey|api_key)\s*=/.test(html), 'key tidak disimpan ke state');
const fn = readFileSync(new URL(
  '../supabase/functions/virtual-office-api/index.ts', import.meta.url), 'utf8');
assert.ok(fn.includes('ADMIN_ONLY'), 'pengaturan AI khusus admin');
assert.ok(!/json\(\{[^}]*api_key/.test(fn), 'respons tidak memuat api_key');
assert.ok(fn.includes('company_ai_secrets SENGAJA tidak ikut'),
  'cadangan tidak mengekspor secret');
const sql = readFileSync(new URL(
  '../supabase/migrations/20261211000000_virtual_office_stage3.sql',
  import.meta.url), 'utf8');
assert.ok(sql.includes('revoke all on public.company_ai_secrets from anon, authenticated'));
assert.ok(!/create policy[^;]*company_ai_secrets/.test(sql),
  'tabel secret tanpa policy baca');

console.log('stage3.test.mjs: semua pengujian lulus');
