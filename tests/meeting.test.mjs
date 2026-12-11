import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateMeetingUrl, validateMeetingLinks, normalizeMeetingLinks,
  canManageMeeting,
} from '../lib/meeting-logic.mjs';

// Kosong diperbolehkan untuk menghapus link.
assert.equal(validateMeetingUrl('zoom', ''), '');
assert.equal(validateMeetingUrl('whatsapp', '  '), '');

// Domain resmi yang diterima.
assert.equal(validateMeetingUrl('whatsapp', 'https://chat.whatsapp.com/AbC123'),
  'https://chat.whatsapp.com/AbC123');
assert.equal(validateMeetingUrl('whatsapp', 'https://wa.me/6281200000000'),
  'https://wa.me/6281200000000');
assert.equal(validateMeetingUrl('whatsapp', 'https://api.whatsapp.com/send?phone=62812'),
  'https://api.whatsapp.com/send?phone=62812');
assert.equal(validateMeetingUrl('telegram', 'https://t.me/grup_contoh'),
  'https://t.me/grup_contoh');
assert.equal(validateMeetingUrl('telegram', 'https://telegram.me/grup_contoh'),
  'https://telegram.me/grup_contoh');
assert.equal(validateMeetingUrl('zoom', 'https://zoom.us/j/123456789'),
  'https://zoom.us/j/123456789');
assert.equal(validateMeetingUrl('zoom', 'https://us02web.zoom.us/j/123456789?pwd=abc'),
  'https://us02web.zoom.us/j/123456789?pwd=abc');

// Domain peniru, http, kredensial, dan port khusus ditolak.
for (const [kind, url] of [
  ['whatsapp', 'https://chat.whatsapp.com.jahat.example/abc'],
  ['whatsapp', 'https://whatsapp.com/abc'],
  ['telegram', 'https://t.me.jahat.example/abc'],
  ['zoom', 'https://zoom.us.jahat.example/j/1'],
  ['zoom', 'https://jahatzoom.us/j/1'],
  ['zoom', 'http://zoom.us/j/1'],
  ['zoom', 'https://user:rahasia@zoom.us/j/1'],
  ['zoom', 'https://zoom.us:8443/j/1'],
  ['telegram', 'bukan-url'],
]) assert.throws(() => validateMeetingUrl(kind, url), /MEETING_.*_URL_INVALID/);

assert.deepEqual(validateMeetingLinks({
  whatsapp: 'https://chat.whatsapp.com/abc', telegram: '', zoom: 'https://zoom.us/j/1',
}), { whatsapp: 'https://chat.whatsapp.com/abc', telegram: '', zoom: 'https://zoom.us/j/1' });
assert.deepEqual(normalizeMeetingLinks({
  whatsapp: 'https://jahat.example', telegram: 'https://t.me/ok', zoom: 42,
}), { whatsapp: '', telegram: 'https://t.me/ok', zoom: '' });
assert.deepEqual(normalizeMeetingLinks(null), { whatsapp: '', telegram: '', zoom: '' });

// Hanya HO/admin aktif di server; demo lokal boleh.
assert.equal(canManageMeeting({ serverMode: false, me: null }), true);
assert.equal(canManageMeeting({ serverMode: true, me: { role: 'ho', status: 'active' } }), true);
assert.equal(canManageMeeting({ serverMode: true, me: { role: 'admin', status: 'active' } }), true);
assert.equal(canManageMeeting({ serverMode: true, me: { role: 'employee', status: 'active' } }), false);
assert.equal(canManageMeeting({ serverMode: true, me: { role: 'admin', status: 'pending' } }), false);

// Pemeriksaan statis frontend/backend/migrasi.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
for (const needle of ['📹 Ruang Rapat', 'id="page-rapat"', 'meeting-whatsapp-link',
  'meeting-telegram-link', 'meeting-zoom-link', 'meeting-form',
  'save_meeting_links', "id:'meeting',name:'Ruang Rapat'",
  'Belum diatur HO/admin'])
  assert.ok(html.includes(needle), 'frontend memuat: ' + needle);
const fn = readFileSync(new URL(
  '../supabase/functions/virtual-office-api/index.ts', import.meta.url), 'utf8');
for (const needle of ['save_meeting_links', 'meeting_whatsapp_url',
  'meeting_telegram_url', 'meeting_zoom_url', 'validateMeetingLinks',
  '!["meeting", "ai", "operator"].includes(k)'])
  assert.ok(fn.includes(needle), 'Edge Function memuat: ' + needle);
assert.match(fn, /case "save_meeting_links": \{[\s\S]*?if \(!isAdmin\(me\)\) throw new Error\("ADMIN_ONLY"\)/);
const sql = readFileSync(new URL(
  '../supabase/migrations/20261214000000_virtual_office_meeting_room.sql',
  import.meta.url), 'utf8');
for (const needle of ['meeting_whatsapp_url', 'meeting_telegram_url',
  'meeting_zoom_url', "'meeting', 'Ruang Rapat'", 'on conflict (company_id, client_key) do nothing'])
  assert.ok(sql.includes(needle), 'migrasi memuat: ' + needle);

console.log('meeting.test.mjs: semua pengujian lulus');
