import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Ambil fungsi officeLayout langsung dari index.html agar test menguji kode asli.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const m = html.match(/function officeLayout\(count\)\{[\s\S]*?\n\}/);
assert.ok(m, 'officeLayout ada di index.html');
const officeLayout = eval('(' + m[0].replace('function officeLayout', 'function') + ')');

// <=4 ruangan: tata letak lama 2 baris berhadapan dipertahankan.
for (const n of [1, 2, 3, 4]) {
  const l = officeLayout(n);
  assert.equal(l.multi, false, n + ' ruangan bukan multi-baris');
  assert.equal(l.rows, 2);
  assert.equal(l.layoutD, 18.2);
}
assert.equal(officeLayout(4).cols, 2);

// >4 ruangan: maksimal 4 menyamping, lorong silang simpang empat di tengah.
for (const n of [5, 6, 7, 8, 9, 10, 11, 12]) {
  const l = officeLayout(n);
  assert.equal(l.multi, true, n + ' ruangan multi-baris');
  assert.ok(l.cols <= 4, n + ' ruangan maks 4 menyamping, dapat ' + l.cols);
  assert.ok(l.rows * l.cols >= n, 'semua ruangan muat');
}
// 5-6 = 3 baris x 2; 8 = 4+4 simpang empat di tengah; 9-12 = 3 baris x 4.
assert.equal(officeLayout(5).rows, 3); assert.equal(officeLayout(5).cols, 2);
assert.equal(officeLayout(6).rows, 3);
assert.equal(officeLayout(8).rows, 2); assert.equal(officeLayout(8).cols, 4);
assert.equal(officeLayout(9).rows, 3); assert.equal(officeLayout(9).cols, 4);
assert.equal(officeLayout(12).rows, 3); assert.equal(officeLayout(12).cols, 4);
// Lebar = 4 ruangan + lorong memanjang tengah 3.0.
assert.equal(officeLayout(12).totalW, 4 * 7.3 + 3.0);
// >12: menyamping tetap maks 4, baris yang bertambah.
assert.equal(officeLayout(16).cols, 4);
assert.equal(officeLayout(16).rows, 4);

// Lorong + pintu menghadap lorong + jalur antarlorong ada di kode.
for (const needle of ['corridorZs', 'myCorridorZ', 'corridorPath', 'aisleX',
  'simpang empat', 'visitCorridorZ'])
  assert.ok(html.includes(needle), 'index.html memuat: ' + needle);

console.log('layout-3-baris: OK');
