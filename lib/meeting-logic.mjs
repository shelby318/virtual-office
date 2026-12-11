// Logika murni Ruang Rapat Virtual Office — cerminan validasi yang sama di
// frontend dan Edge Function. Link rapat bukan secret, tetapi hanya
// HO/admin aktif yang boleh mengubahnya di mode server.

export const MEETING_HOSTS = {
  whatsapp: ['chat.whatsapp.com', 'wa.me', 'api.whatsapp.com'],
  telegram: ['t.me', 'telegram.me'],
};

export function validateMeetingUrl(kind, value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw.length > 2048) throw new Error(`MEETING_${kind.toUpperCase()}_URL_INVALID`);
  let u;
  try { u = new URL(raw); } catch {
    throw new Error(`MEETING_${kind.toUpperCase()}_URL_INVALID`);
  }
  const host = u.hostname.toLowerCase();
  const hostOk = kind === 'zoom'
    ? host === 'zoom.us' || host.endsWith('.zoom.us')
    : (MEETING_HOSTS[kind] || []).includes(host);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !hostOk)
    throw new Error(`MEETING_${kind.toUpperCase()}_URL_INVALID`);
  return u.toString();
}

export function validateMeetingLinks(input = {}) {
  return {
    whatsapp: validateMeetingUrl('whatsapp', input.whatsapp),
    telegram: validateMeetingUrl('telegram', input.telegram),
    zoom: validateMeetingUrl('zoom', input.zoom),
  };
}

export function normalizeMeetingLinks(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { whatsapp: '', telegram: '', zoom: '' };
  for (const kind of Object.keys(out)) {
    try { out[kind] = validateMeetingUrl(kind, src[kind]); } catch { out[kind] = ''; }
  }
  return out;
}

// Demo lokal: pemilik perangkat adalah admin. Server: HO/admin aktif saja.
export function canManageMeeting({ serverMode, me } = {}) {
  if (!serverMode) return true;
  return !!me && me.status === 'active' && (me.role === 'ho' || me.role === 'admin');
}
