// Logika murni Tahap 2 Virtual Office — dipakai pengujian lokal (mock).
// Implementasi server sebenarnya ada di SQL (RPC) + Edge Function.

export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
// Batas baru (12 Des 2026): total karyawan aktif maks 12, campuran
// manusia/AI bebas. Dulu 10 manusia + 2 agent (= 12), jadi perusahaan lama
// yang penuh tidak ada yang melanggar batas baru.
export const FREE_LIMITS = { total: 12 };

export function inviteState(invite, now = Date.now()) {
  if (!invite) return 'missing';
  if (invite.revoked_at) return 'revoked';
  if (invite.used_at) return 'used';
  if (new Date(invite.expires_at).getTime() <= now) return 'expired';
  return 'valid';
}

// Anggota active tidak perlu undangan ulang; archived/pending perlu undangan valid.
export function canAccess(member, invite, now = Date.now()) {
  if (member && member.status === 'active') return { ok: true, via: 'member' };
  if (inviteState(invite, now) === 'valid') return { ok: true, via: 'invite' };
  return { ok: false, via: inviteState(invite, now) };
}

// Absensi kepercayaan: tekan 1 = masuk, tekan 2 = pulang, tekan 3 = ditolak.
export function nextClock(record, nowIso) {
  if (!record || !record.clock_in_at)
    return { action: 'clock_in', record: { ...(record || {}), clock_in_at: nowIso, clock_out_at: null } };
  if (!record.clock_out_at)
    return { action: 'clock_out', record: { ...record, clock_out_at: nowIso } };
  return { action: 'already_complete', record };
}

// Pemisahan perusahaan: hanya baris company_id yang sama yang boleh terlihat.
export function scopeToCompany(rows, companyId) {
  return rows.filter((r) => r.company_id === companyId);
}

export function checkFreeLimit(employees, candidate) {
  const active = employees.filter((e) => !e.archived_at && e.id !== candidate.id);
  return active.length < FREE_LIMITS.total;
}

export function slugify(name) {
  return String(name || '').toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 49) || 'perusahaan';
}

// B2: client_key hanya pola aman (menutup XSS lewat id + kerusakan filter
// PostgREST). Sama dengan validasi di Edge Function.
export const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const isValidClientKey = (value) => CLIENT_KEY_RE.test(String(value ?? ''));

// B3: hanya record yang dikenal klien dan hilang dari daftarnya yang boleh
// dihapus. Record orang lain yang belum dikenal klien tidak pernah masuk
// daftar hapus; tanpa daftar known, tidak ada yang dihapus.
export function missingKnown(known, current) {
  const cur = new Set(current || []);
  return [...new Set((known || []).filter(isValidClientKey))]
    .filter((k) => !cur.has(k));
}

// B5: undangan idempoten — anggota pending/active yang mengirim ulang kode
// yang sama dianggap sukses; archived tetap wajib undangan valid baru.
export function inviteAcceptOutcome(member, invite, now = Date.now()) {
  if (member && (member.status === 'pending' || member.status === 'active'))
    return { ok: true, via: 'member', status: member.status };
  if (inviteState(invite, now) === 'valid') return { ok: true, via: 'invite' };
  return { ok: false, via: inviteState(invite, now) };
}
