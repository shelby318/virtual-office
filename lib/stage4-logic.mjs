// Logika murni Tahap 4 Virtual Office (dipakai uji lokal; cerminan aturan
// yang sama ditegakkan ulang di Edge Function/SQL).
export const LANGS = ['id', 'en', 'su', 'jv'];
export const nextLang = (cur) => LANGS[(LANGS.indexOf(cur) + 1) % LANGS.length] || 'id';

// Musik, dekorasi, dan daftar website hanya HO/admin aktif.
// Mode demo lokal (tanpa server) dianggap admin perangkat sendiri.
export function canManageStage4({ serverMode, me } = {}) {
  if (!serverMode) return true;
  return !!me && me.status === 'active' && (me.role === 'ho' || me.role === 'admin');
}

export const MUSIC_MAX_BYTES = 10 * 1024 * 1024; // 10 MB per lagu
export function validateMp3({ name = '', type = '', size = 0 } = {}) {
  if (!/\.mp3$/i.test(name)) throw new Error('MUSIC_NOT_MP3');
  if (type && !['audio/mpeg', 'audio/mp3', 'audio/x-mpeg', ''].includes(type))
    throw new Error('MUSIC_NOT_MP3');
  if (!size || size > MUSIC_MAX_BYTES) throw new Error('MUSIC_TOO_LARGE');
  return true;
}

export const DECOR_PRESETS = ['standar', 'hangat', 'minimal', 'ceria'];
export function normalizeDecor(input = {}) {
  const out = {};
  for (const [room, cfg] of Object.entries(input || {})) {
    if (!cfg || typeof cfg !== 'object') continue;
    out[room] = {
      preset: DECOR_PRESETS.includes(cfg.preset) ? cfg.preset : 'standar',
      wall: /^#[0-9a-f]{6}$/i.test(cfg.wall || '') ? cfg.wall : '',
      accent: /^#[0-9a-f]{6}$/i.test(cfg.accent || '') ? cfg.accent : '',
    };
  }
  return out;
}

export function validateOperatorSite({ name = '', url = '', accountLabel = '' } = {}) {
  if (!String(name).trim()) throw new Error('SITE_NAME_REQUIRED');
  let u;
  try { u = new URL(String(url).trim()); } catch { throw new Error('SITE_URL_INVALID'); }
  if (u.protocol !== 'https:' || u.username || u.password)
    throw new Error('SITE_URL_INVALID');
  // Label akun saja; kata sandi tidak pernah diterima/disimpan.
  return { name: String(name).trim().slice(0, 80), url: u.toString(),
    accountLabel: String(accountLabel || '').trim().slice(0, 80) };
}

// Antrean Operator Web: queued -> running -> done|failed.
// Tanpa worker eksternal terhubung, tugas tetap queued (tidak diklaim jalan).
export function operatorTransition(job, action, extra = {}) {
  const now = extra.now || new Date().toISOString();
  if (action === 'claim') {
    if (job.status !== 'queued') throw new Error('JOB_NOT_QUEUED');
    return { ...job, status: 'running', claimed_by: extra.worker || 'worker',
      claimed_at: now, heartbeat_at: now };
  }
  if (action === 'complete' || action === 'fail') {
    if (job.status !== 'running') throw new Error('JOB_NOT_RUNNING');
    return { ...job, status: action === 'complete' ? 'done' : 'failed',
      result: action === 'complete' ? String(extra.result || '').slice(0, 8000) : job.result || '',
      error: action === 'fail' ? String(extra.error || 'Worker gagal').slice(0, 500) : '',
      finished_at: now };
  }
  throw new Error('JOB_ACTION_INVALID');
}

export function workerConnected(lastSeenAt, nowMs = Date.now()) {
  if (!lastSeenAt) return false;
  return nowMs - Date.parse(lastSeenAt) < 2 * 60 * 1000;
}

// Asisten AI + Operator Web ikut batas total 12 karyawan manusia+AI.
export function agentKindOf(emp) {
  return emp?.agent_kind === 'operator' ? 'operator' : 'assistant';
}
export function checkTotalAgentLimit(employees, candidate) {
  const active = (employees || []).filter((e) => !e.archived_at);
  if (active.some((e) => e.id === candidate.id)) return true;
  return active.length < 12;
}
