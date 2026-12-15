// Hapus karyawan/divisi dua langkah (15 Des 2026): confirm() bawaan
// diblokir di iframe mini app Telegram sehingga tombol Hapus tidak
// bereaksi. Klik pertama mempersenjatai tombol ("Yakin hapus?"),
// klik kedua menghapus; tanpa klik kedua tombol pulih setelah 4 detik.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

assert.ok(html.includes('function armDelete(el,action)'), 'helper armDelete ada');
assert.ok(html.includes("el.textContent='Yakin hapus?'"), 'klik pertama mengubah label');
assert.ok(html.includes('if(el.dataset.armed){action();return;}'), 'klik kedua menjalankan hapus');
assert.ok(html.includes('delete el.dataset.armed'), 'tombol pulih bila tidak diklik lagi');
assert.ok(html.includes("armDelete(el,()=>{S.employees=S.employees.filter"), 'hapus karyawan memakai armDelete');
assert.ok(html.includes("armDelete(el,()=>{S.divisions=S.divisions.filter"), 'hapus divisi memakai armDelete');
assert.ok(!html.includes("data-emp-del]')){if(confirm"), 'hapus karyawan tidak lagi memakai confirm()');
assert.ok(html.includes("toast('Ruangan bawaan tidak bisa dihapus')"), 'ruangan bawaan tetap dilindungi');
assert.ok(html.includes('toast(t(\'divHasEmp\'))'), 'divisi berisi karyawan tetap dilindungi');

console.log('hapus-dua-langkah.test.mjs: semua pengujian lulus');
