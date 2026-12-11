// Uji revisi Virtual Office 1-9 (Martin, 11 Des 2026 malam). Statis.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const html = read('../index.html');
const fn = read('../supabase/functions/virtual-office-api/index.ts');
const mig = read('../supabase/migrations/20261217000000_virtual_office_revisi_1_9.sql');

// 1-3 gelembung menu, panel tersembunyi, dashboard bersih
assert.ok(html.includes('bubble-icon') && html.includes('border-radius:50%'));
assert.ok(html.includes('aside{position:fixed') && html.includes('translateX(105%)'));
assert.ok(html.includes("id=\"panel-close\""));
assert.ok(!html.includes('nav.tabs{display:flex;border-bottom'));
// 4-5 undangan per karyawan
assert.ok(mig.includes('add column if not exists employee_id'));
assert.ok(mig.includes('INVITE_EMPLOYEE_ALREADY_BOUND'));
assert.ok(mig.includes("'employee','active'"), 'klik link langsung aktif');
assert.ok(mig.includes('member_id = m.id'), 'akun terikat avatar');
assert.ok(fn.includes('employee_client_key') && fn.includes('EMPLOYEE_ALREADY_BOUND'));
assert.ok(html.includes('btn-emp-invite') && html.includes('Generate Link Undangan'));
assert.ok(!html.includes('gate-invite-code'), 'tanpa input kode undangan');
// 6 chat identitas terikat
assert.ok(fn.includes('boundEmp?.client_key'));
assert.ok(html.includes('chat-sender').valueOf && html.includes("$('chat-sender').disabled=!!mine"));
// 7 meeting klik
assert.ok(html.includes('meetingRoom=true') && html.includes("showTab('rapat')"));
// 8 avatar sendiri + aksesoris
for (const a of ['topi','kacamata','headphone','mahkota','pita','bintang']) {
  assert.ok(html.includes(a) && mig.includes(a), 'aksesoris '+a);
}
assert.ok(html.includes('detail-edit-avatar') && html.includes('detail-edit-decor'));
assert.ok(fn.includes('case "update_my_employee"'));
// 9 avatar lain
assert.ok(html.includes('detail-chat') && html.includes('detail-help-task'));
assert.ok(html.includes('Minta Bantuan Tugas'));
console.log('revisi-1-9.test.mjs OK');
