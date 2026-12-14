// Buat Kantor Baru selalu terlihat + pemilih kantor + ganti admin/HO
// (perintah Martin 14 Des 2026). Uji statis frontend/server; uji akun
// Telegram asli tetap terpisah dan tidak diklaim di sini.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const html = read('../index.html');
const fn = read('../supabase/functions/virtual-office-api/index.ts');

// Buat Kantor Baru ada di panel perusahaan terhubung, bukan hanya needs_company.
assert.ok(html.includes('id="srv-new-company-btn"'), 'tombol Buat Kantor Baru');
assert.ok(html.includes('Buat Kantor Baru (jadi HO/Admin)'), 'label tombol');
assert.ok(html.includes("$('srv-new-company-btn').onclick"), 'tombol terhubung');
assert.ok(html.includes('id="srv-my-companies"'), 'daftar Kantor Saya');
assert.ok(html.includes('data-switch-company'), 'pemilih antarperusahaan');
assert.ok(html.includes('async function switchCompany'), 'fungsi pindah kantor');
// Gagal buat kantor saat sudah terhubung tidak melempar ke needs_company.
assert.ok(html.includes('wasConnected'), 'error buat kantor menjaga sesi lama');

// Server: create_company tidak menolak akun yang sudah punya perusahaan,
// dan bootstrap/create mengembalikan daftar kantor akun itu.
assert.ok(fn.includes('async function myCompanies'), 'helper myCompanies');
assert.ok((fn.match(/my_companies: await myCompanies\(tid\)/g) || []).length >= 3,
  'bootstrap, create_company, transfer mengembalikan my_companies');
const createCase = fn.slice(fn.indexOf('case "create_company"'),
  fn.indexOf('case "transfer_admin"'));
assert.ok(!createCase.includes('ALREADY_HAS_COMPANY'),
  'create_company boleh untuk anggota kantor lain');

// Ganti admin/HO di UI: konfirmasi + opsi keluar.
assert.ok(html.includes('id="srv-transfer-btn"'), 'tombol ganti admin');
assert.ok(html.includes('id="srv-transfer-leave"'), 'opsi keluar setelah pindah');
assert.ok(html.includes("confirm('Pindahkan status"), 'konfirmasi sebelum pindah');
assert.ok(html.includes("api('transfer_admin'"), 'UI memanggil transfer_admin');

// Server transfer_admin: hanya admin aktif, penerima anggota aktif
// perusahaan sama, penerima dinaikkan sebelum pengirim diturunkan.
const tr = fn.slice(fn.indexOf('case "transfer_admin"'),
  fn.indexOf('case "create_invite"'));
assert.ok(tr.includes('requireActive(payload.company_id, tid)'), 'pengirim aktif');
assert.ok(tr.includes('if (!isAdmin(me))'), 'hanya HO/admin');
assert.ok(tr.includes('TRANSFER_TARGET_NOT_ACTIVE_MEMBER'), 'penerima aktif');
assert.ok(tr.includes('company_id=eq.${payload.company_id}'), 'perusahaan sama');
assert.ok(tr.indexOf('role: newRole') < tr.indexOf('role: "employee"'),
  'penerima naik dulu, perusahaan tidak tanpa admin');
assert.ok(tr.includes('targetId === me.id'), 'tidak pindah ke diri sendiri');

console.log('kantor-baru-ganti-admin.test.mjs: semua pengujian lulus');
