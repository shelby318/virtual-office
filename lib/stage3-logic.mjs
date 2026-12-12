// Logika murni Tahap 3 Virtual Office — dipakai pengujian lokal (mock).
// Implementasi server sebenarnya ada di Edge Function virtual-office-api;
// aturan di sini harus sama dengan yang ditegakkan server.

export const AI_PROVIDERS = {
  groq: { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  custom: { label: 'OpenAI-compatible lain', baseUrl: '' },
};
// Total karyawan manusia+AI maks 12 (campuran bebas); tidak ada lagi
// batas khusus jumlah agent.
export const MAX_EMPLOYEES = 12;

// B6: host penyedia AI yang boleh menerima kunci API terdekripsi.
// Harus sama dengan daftar di Edge Function virtual-office-api.
export const AI_ALLOWED_HOSTS = new Set([
  'api.openai.com', 'api.anthropic.com', 'api.groq.com', 'openrouter.ai',
  'generativelanguage.googleapis.com', 'aiplatform.googleapis.com',
  'api.deepseek.com', 'api.x.ai', 'api.mistral.ai', 'api.together.xyz',
  'api.fireworks.ai', 'api.cerebras.ai', 'api.sambanova.ai',
  'api.perplexity.ai', 'api.cohere.com', 'api.deepinfra.com',
  'api.novita.ai', 'api.siliconflow.cn', 'api.siliconflow.com',
  'dashscope.aliyuncs.com', 'api.moonshot.ai', 'api.z.ai',
  'open.bigmodel.cn', 'api.minimax.io', 'api.huggingface.co',
  'router.huggingface.co', 'api.cloudflare.com',
]);
export const AI_ALLOWED_SUFFIXES = ['.openai.azure.com', '.amazonaws.com'];
export function aiHostAllowed(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') ||
      host.endsWith('.internal') || /^[0-9.]+$/.test(host) ||
      host.includes(':') || host.includes('['))
    return false;
  return AI_ALLOWED_HOSTS.has(host) ||
    AI_ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

// Provider + base URL OpenAI-compatible. Custom wajib https, tanpa
// kredensial/query di URL, dan host harus penyedia AI yang dikenal (B6).
export function resolveProvider(provider, baseUrl) {
  const p = AI_PROVIDERS[provider];
  if (!p) throw new Error('PROVIDER_INVALID');
  if (provider !== 'custom') return { provider, baseUrl: p.baseUrl };
  let u;
  try { u = new URL(String(baseUrl || '')); } catch { throw new Error('BASE_URL_INVALID'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.search ||
      (u.port && u.port !== '443'))
    throw new Error('BASE_URL_INVALID');
  if (!aiHostAllowed(u.hostname)) throw new Error('BASE_URL_NOT_ALLOWED');
  return { provider, baseUrl: u.toString().replace(/\/$/, '') };
}

export const isAdminRole = (role) => role === 'ho' || role === 'admin';

// Hanya HO/admin aktif yang boleh menyimpan/menguji/menghapus API key,
// mengatur jadwal agent, dan mengubah link Drive.
export function canManageAi(member) {
  return !!member && member.status === 'active' && isAdminRole(member.role);
}

// Status yang boleh sampai ke frontend: TIDAK PERNAH berisi key.
export function aiSettingsStatus(row) {
  if (!row) return { configured: false, provider: '', model: '' };
  return { configured: true, provider: row.provider, model: row.model };
}

const SECRET_KEY_RE = /(api[_-]?key|secret|token|password|ciphertext)/i;
// Buang field rahasia apa pun sebelum data masuk localStorage/ekspor JSON.
export function sanitizeForClient(value) {
  if (Array.isArray(value)) return value.map(sanitizeForClient);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value))
      if (!SECRET_KEY_RE.test(k)) out[k] = sanitizeForClient(v);
    return out;
  }
  return value;
}

export function checkAgentLimit(employees, candidate) {
  const active = employees.filter((e) => !e.archived_at && e.id !== candidate.id);
  return active.length < MAX_EMPLOYEES;
}

// Jadwal berikutnya. 'interval': +N jam dari waktu jalan.
// 'daily': pukul HH:MM zona waktu perusahaan berikutnya (offset menit dari UTC
// diberikan pemanggil agar fungsi ini murni dan bisa diuji).
export function nextRunAt(schedule, fromMs, tzOffsetMinutes = 420) {
  if (schedule.frequency === 'interval') {
    const h = Math.min(168, Math.max(1, Number(schedule.interval_hours) || 24));
    return new Date(fromMs + h * 3600 * 1000).toISOString();
  }
  const [hh, mm] = String(schedule.daily_time || '09:00').split(':').map(Number);
  const local = new Date(fromMs + tzOffsetMinutes * 60000);
  let target = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hh, mm)
    - tzOffsetMinutes * 60000;
  if (target <= fromMs) target += 24 * 3600 * 1000;
  return new Date(target).toISOString();
}

export function dueSchedules(schedules, nowMs) {
  return schedules.filter((s) => s.enabled && new Date(s.next_run_at).getTime() <= nowMs);
}

// Menjalankan tugas agent dengan pemanggil AI yang disuntikkan (mock di uji
// lokal, fetch provider sungguhan di server). Hasil masuk papan tugas.
export async function runAgentTask(task, agent, callAi) {
  const running = { ...task, status: 'doing', result: '', run_error: '' };
  try {
    const reply = await callAi([
      { role: 'system', content: agent.instructions || `Kamu ${agent.name}, asisten AI perusahaan.` },
      { role: 'user', content: task.title },
    ]);
    return { ...running, status: 'done', result: String(reply || '').trim(),
      completed_at: new Date().toISOString() };
  } catch (e) {
    return { ...running, status: 'todo', run_error: String(e?.message || e) };
  }
}

// Link Drive admin: hanya https ke domain Google Drive/Docs.
export function validateDriveUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { throw new Error('DRIVE_URL_INVALID'); }
  if (u.protocol !== 'https:' ||
      !['drive.google.com', 'docs.google.com'].includes(u.hostname))
    throw new Error('DRIVE_URL_INVALID');
  return u.toString();
}
