// Virtual Office Tahap 2+3+4 — Edge Function (Deno, Supabase).
// Tahap 4: musik MP3 (Storage privat), dekorasi ruangan, Ruang Operator Web.
// Operator Web JUJUR: browser agent TIDAK berjalan di Supabase. Tugas masuk
// antrean operator_jobs; worker browser eksternal admin mengambilnya dengan
// secret khusus perusahaan (hash saja di database) dan mengirim hasil.
// Tahap 3: Ruang Asisten AI. API key perusahaan hanya hidup di server:
// tersimpan terenkripsi AES-GCM di company_ai_secrets (tanpa policy baca),
// tidak pernah dikembalikan ke frontend (hanya status terpasang).
// Satu-satunya jalur data frontend -> Supabase. Memvalidasi Telegram WebApp
// initData (HMAC) lalu memakai service role. Rahasia HANYA dari environment:
//   TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
// (dua terakhir otomatis tersedia di Supabase Edge Functions).
// Deploy: supabase functions deploy virtual-office-api --no-verify-jwt
//   (--no-verify-jwt karena autentikasi memakai initData Telegram, bukan JWT Supabase)

const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
// Pemicu jadwal (pg_cron/pg_net atau cron eksternal) memakai secret ini,
// bukan initData Telegram. Opsional VO_AI_MOCK=1 hanya untuk uji lokal.
const CRON_SECRET = Deno.env.get("VO_CRON_SECRET") ?? "";
const AI_MOCK = Deno.env.get("VO_AI_MOCK") === "1";

const cors = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "content-type, apikey, authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });

async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey(
    "raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
}
const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

interface TgUser { id: number; username?: string; first_name?: string; last_name?: string }

// Validasi initData sesuai dokumentasi Telegram WebApp.
async function validateInitData(initData: string): Promise<{ user: TgUser; startParam: string }> {
  if (!BOT_TOKEN) throw new Error("SERVER_NOT_CONFIGURED");
  const params = new URLSearchParams(initData);
  const hash = params.get("hash") ?? "";
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(new TextEncoder().encode("WebAppData"), BOT_TOKEN);
  const expected = hex(await hmac(secret, check));
  if (!hash || !timingSafeEqual(expected, hash)) throw new Error("INITDATA_INVALID");
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!authDate || Date.now() / 1000 - authDate > 86400) throw new Error("INITDATA_EXPIRED");
  const user = JSON.parse(params.get("user") ?? "{}") as TgUser;
  if (!user.id) throw new Error("INITDATA_NO_USER");
  return { user, startParam: params.get("start_param") ?? "" };
}

// REST PostgREST dengan service role (melewati RLS; otorisasi dicek di sini).
async function db(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`DB_${res.status}:${data?.message ?? text}`);
  return data;
}
const rpc = (fn: string, args: Record<string, unknown>) =>
  db(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
const q = (table: string, query: string) => db(`${table}?${query}`);

async function notify(chatId: number | null | undefined, text: string): Promise<void> {
  if (!chatId || !BOT_TOKEN) return;
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
  } catch { /* notifikasi gagal tidak menggagalkan aksi utama */ }
}

const isAdmin = (m: any) => m && m.status === "active" && (m.role === "ho" || m.role === "admin");
const displayName = (u: TgUser) =>
  [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || "Karyawan";
const slugify = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 49) || "perusahaan";

async function membership(companyId: string, telegramId: number) {
  const rows = await q("members",
    `company_id=eq.${companyId}&telegram_id=eq.${telegramId}&select=*`);
  return rows[0] ?? null;
}
async function requireActive(companyId: string, telegramId: number) {
  const m = await membership(companyId, telegramId);
  if (!m || m.status !== "active") throw new Error("NOT_ACTIVE_MEMBER");
  return m;
}
async function log(companyId: string, actorId: string | null, action: string) {
  await db("activity_log", {
    method: "POST",
    body: JSON.stringify({ company_id: companyId, actor_member_id: actorId, action }),
  }).catch(() => {});
}

/* ---------- Tahap 3: Asisten AI ---------- */
const AI_PROVIDERS: Record<string, string> = {
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  custom: "",
};
// B2: client_key hanya pola aman. Menutup XSS lewat id dan kerusakan filter
// PostgREST (koma/kutip/kurung di not.in). Kunci sah aplikasi: uid acak,
// emp-<uuid>, agent-…, sched-<uuid>-<timestamp>, op-… (semua cocok pola ini).
const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{1,80}$/;
function validClientKey(value: unknown): string {
  const key = String(value ?? "");
  if (!CLIENT_KEY_RE.test(key)) throw new Error("CLIENT_KEY_INVALID");
  return key;
}
const validClientKeyOrEmpty = (value: unknown) => {
  const key = String(value ?? "");
  return CLIENT_KEY_RE.test(key) ? key : "";
};
// B3: kunci yang DIKENAL klien (pernah diterima dari server). Hanya record
// dikenal yang hilang dari daftar klien yang boleh dihapus/diarsipkan;
// record baru buatan orang lain yang belum dikenal klien tidak disentuh.
// Klien lama tanpa daftar known = tidak ada penghapusan massal sama sekali.
function knownKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => String(v ?? ""))
    .filter((k) => CLIENT_KEY_RE.test(k)))].slice(0, 2000);
}
const missingKnown = (known: string[], current: string[]) => {
  const cur = new Set(current);
  return known.filter((k) => !cur.has(k));
};
const inList = (keys: string[]) => keys.map((k) => `"${k}"`).join(",");

// B6: kunci API terdekripsi hanya boleh dikirim ke host penyedia AI yang
// dikenal. Host lain (termasuk IP privat/localhost) ditolak sebelum dekripsi.
const AI_ALLOWED_HOSTS = new Set([
  "api.openai.com", "api.anthropic.com", "api.groq.com", "openrouter.ai",
  "generativelanguage.googleapis.com", "aiplatform.googleapis.com",
  "api.deepseek.com", "api.x.ai", "api.mistral.ai", "api.together.xyz",
  "api.fireworks.ai", "api.cerebras.ai", "api.sambanova.ai",
  "api.perplexity.ai", "api.cohere.com", "api.deepinfra.com",
  "api.novita.ai", "api.siliconflow.cn", "api.siliconflow.com",
  "dashscope.aliyuncs.com", "api.moonshot.ai", "api.z.ai",
  "open.bigmodel.cn", "api.minimax.io", "api.huggingface.co",
  "router.huggingface.co", "api.cloudflare.com",
]);
const AI_ALLOWED_SUFFIXES = [".openai.azure.com", ".amazonaws.com"];
function aiHostAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") ||
      host.endsWith(".internal") || /^[0-9.]+$/.test(host) ||
      host.includes(":") || host.includes("["))
    return false;
  return AI_ALLOWED_HOSTS.has(host) ||
    AI_ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
function resolveProvider(provider: string, baseUrl: string) {
  if (!(provider in AI_PROVIDERS)) throw new Error("PROVIDER_INVALID");
  if (provider !== "custom") return { provider, baseUrl: AI_PROVIDERS[provider] };
  let u: URL;
  try { u = new URL(String(baseUrl || "")); } catch { throw new Error("BASE_URL_INVALID"); }
  if (u.protocol !== "https:" || u.username || u.password || u.search ||
      (u.port && u.port !== "443"))
    throw new Error("BASE_URL_INVALID");
  if (!aiHostAllowed(u.hostname)) throw new Error("BASE_URL_NOT_ALLOWED");
  return { provider, baseUrl: u.toString().replace(/\/$/, "") };
}
function validateDriveUrl(url: string): string {
  const s = String(url || "").trim();
  if (!s) return "";
  let u: URL;
  try { u = new URL(s); } catch { throw new Error("DRIVE_URL_INVALID"); }
  if (u.protocol !== "https:" ||
      !["drive.google.com", "docs.google.com"].includes(u.hostname))
    throw new Error("DRIVE_URL_INVALID");
  return u.toString();
}
const MEETING_HOSTS: Record<string, string[]> = {
  whatsapp: ["chat.whatsapp.com", "wa.me", "api.whatsapp.com"],
  telegram: ["t.me", "telegram.me"],
};
// Link rapat bukan secret: diatur HO/admin, dibaca semua anggota aktif.
// Kosong berarti link dihapus. Domain dibatasi agar tombol perusahaan
// tidak bisa diarahkan ke situs peniru.
function validateMeetingUrl(kind: string, value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (raw.length > 2048) throw new Error(`MEETING_${kind.toUpperCase()}_URL_INVALID`);
  let u: URL;
  try { u = new URL(raw); } catch {
    throw new Error(`MEETING_${kind.toUpperCase()}_URL_INVALID`);
  }
  const host = u.hostname.toLowerCase();
  const hostOk = kind === "zoom"
    ? host === "zoom.us" || host.endsWith(".zoom.us")
    : (MEETING_HOSTS[kind] ?? []).includes(host);
  if (u.protocol !== "https:" || u.username || u.password || u.port || !hostOk)
    throw new Error(`MEETING_${kind.toUpperCase()}_URL_INVALID`);
  return u.toString();
}
function validateMeetingLinks(payload: any) {
  return {
    meeting_whatsapp_url: validateMeetingUrl("whatsapp", payload.meeting_whatsapp_url),
    meeting_telegram_url: validateMeetingUrl("telegram", payload.meeting_telegram_url),
    meeting_zoom_url: validateMeetingUrl("zoom", payload.meeting_zoom_url),
  };
}
// Enkripsi key perusahaan: AES-GCM, kunci diturunkan dari service role key
// server (tidak pernah keluar server). Rotasi service key = key AI harus
// dimasukkan ulang oleh admin.
async function aiCryptoKey(): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(SERVICE_KEY + ":virtual-office-ai-v1"));
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false,
    ["encrypt", "decrypt"]);
}
const b64 = (buf: Uint8Array) => btoa(String.fromCharCode(...buf));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function encryptAiKey(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, await aiCryptoKey(), new TextEncoder().encode(plain)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return b64(out);
}
async function decryptAiKey(stored: string): Promise<string> {
  const raw = unb64(stored);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12) }, await aiCryptoKey(), raw.slice(12));
  return new TextDecoder().decode(pt);
}
async function aiSecretRow(companyId: string) {
  return (await q("company_ai_secrets", `company_id=eq.${companyId}&select=*`))[0] ?? null;
}
// Status aman untuk frontend: tanpa key, tanpa ciphertext.
const aiStatus = (row: any) => row
  ? { configured: true, provider: row.provider, model: row.model }
  : { configured: false, provider: "", model: "" };

async function callAiWith(settings: { baseUrl: string; model: string; apiKey: string },
  messages: { role: string; content: string }[]): Promise<string> {
  if (AI_MOCK) {
    const last = messages[messages.length - 1]?.content ?? "";
    return `[mock AI] Hasil untuk: ${last.slice(0, 160)}`;
  }
  const res = await fetch(`${settings.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json",
      authorization: `Bearer ${settings.apiKey}` },
    body: JSON.stringify({ model: settings.model, messages, max_tokens: 1200 }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`AI_PROVIDER_${res.status}:${String(data?.error?.message ?? "gagal").slice(0, 200)}`);
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error("AI_EMPTY_REPLY");
  return String(text).trim();
}
async function callCompanyAi(companyId: string,
  messages: { role: string; content: string }[]):
  Promise<{ reply: string; usage: any }> {
  // Siapkan tujuan + key dulu: perusahaan tanpa API key tidak menghabiskan
  // jatah harian. Tes koneksi memakai callAiWith langsung dan TIDAK
  // dihitung; yang dihitung hanya jawaban AI ke pengguna/tugas.
  let settings: { baseUrl: string; model: string; apiKey: string } | null = null;
  if (!AI_MOCK) {
    const row = await aiSecretRow(companyId);
    if (!row) throw new Error("AI_NOT_CONFIGURED");
    // Validasi ulang host tersimpan SEBELUM dekripsi (baris lama mungkin
    // menunjuk host yang kini tidak diizinkan).
    const { baseUrl } = resolveProvider(row.provider, row.base_url);
    settings = { baseUrl, model: row.model,
      apiKey: await decryptAiKey(row.api_key_ciphertext) };
  }
  // Batas jawaban AI harian per perusahaan (diatur HO/admin, 0 = tanpa
  // batas). Klaim atomik di server sebelum memanggil provider; chat antar
  // karyawan manusia tidak pernah lewat sini dan tidak dihitung.
  const usage = await rpc("vo_claim_ai_reply", { p_company_id: companyId });
  if (!usage?.allowed) {
    if (usage?.notify_admin) await notifyAiLimitAdmins(companyId, usage);
    throw new Error(`AI_DAILY_LIMIT_REACHED:${usage?.limit ?? 0}`);
  }
  try {
    const reply = AI_MOCK
      ? await callAiWith({ baseUrl: "", model: "mock", apiKey: "" }, messages)
      : await callAiWith(settings!, messages);
    if (usage.notify_admin) await notifyAiLimitAdmins(companyId, usage);
    return { reply, usage };
  } catch (e) {
    // Provider gagal = tidak ada jawaban terkirim, jatah dilepas lagi.
    await rpc("vo_release_ai_reply",
      { p_company_id: companyId, p_usage_date: usage.usage_date }).catch(() => {});
    throw e;
  }
}
// Beri tahu HO/admin sekali per hari saat batas jawaban AI tercapai.
async function notifyAiLimitAdmins(companyId: string, usage: any) {
  const [company, admins] = await Promise.all([
    q("companies", `id=eq.${companyId}&select=name`).then((r: any) => r[0]),
    q("members",
      `company_id=eq.${companyId}&status=eq.active&role=in.(ho,admin)&select=telegram_id`),
  ]).catch(() => [null, []]);
  const text = `🤖 Batas jawaban AI hari ini tercapai di ${company?.name ?? "perusahaanmu"} ` +
    `(${usage.used}/${usage.limit}). Karyawan AI berhenti menjawab sampai besok. ` +
    `HO/admin bisa menaikkan batasnya di Pengaturan → Batas Jawaban AI, ` +
    `atau isi 0 untuk tanpa batas.`;
  for (const a of admins) await notify(a.telegram_id, text);
}
const aiLimitMessage = (limit: unknown) =>
  `Batas jawaban AI hari ini tercapai (${limit}/${limit}). ` +
  `Karyawan AI berhenti menjawab sampai besok; HO/admin bisa menaikkan ` +
  `batasnya di Pengaturan.`;
async function findAgent(companyId: string, agentClientKey: string) {
  const rows = await q("employees",
    `company_id=eq.${companyId}&client_key=eq.${encodeURIComponent(agentClientKey)}&is_agent=eq.true&archived_at=is.null&select=*`);
  if (!rows[0]) throw new Error("AGENT_NOT_FOUND");
  return rows[0];
}
const agentSystem = (agent: any) =>
  agent.agent_instructions ||
  `Kamu ${agent.name}, asisten AI perusahaan. Jawab ringkas dan jelas dalam Bahasa Indonesia.`;

/* ---------- Grup chat agent di Ruang Rapat (Martin, 16 Des 2026) ----------
   Pilihan ketiga ruang meeting selain Zoom dan grup Telegram/WA: satu
   grup chat berisi karyawan AI perusahaan. Satu putaran dimulai satu
   pesan manusia; frontend meminta jawaban agent satu per satu berurutan
   (indikator mengetik + tombol berhenti sungguhan di sisi pengguna),
   tiap agent paling banyak sekali per putaran, dan konteksnya memuat
   jawaban agent lain di putaran yang sama agar bisa saling menanggapi.
   Satu API key perusahaan dipakai bersama lewat callCompanyAi, jadi
   batas jawaban AI harian tetap berlaku dan terhitung per jawaban. */
const groupMsgOut = (m: any) => ({
  id: m.id, round_id: m.round_id, kind: m.sender_kind,
  from: m.sender_name, role: m.sender_role ?? "",
  sender_client_key: m.sender_client_key ?? "",
  text: m.body, at: Date.parse(m.created_at),
});
async function groupAgents(companyId: string) {
  const rows = await q("employees",
    `company_id=eq.${companyId}&is_agent=eq.true&archived_at=is.null` +
    `&order=created_at.asc&select=client_key,name,role_title,agent_instructions`);
  return rows;
}
const groupAgentOut = (a: any) => ({
  id: a.client_key, name: a.name, role: a.role_title || "Karyawan AI",
});
async function groupAiConfigured(companyId: string): Promise<boolean> {
  if (AI_MOCK) return true;
  const rows = await q("company_ai_secrets",
    `company_id=eq.${companyId}&select=company_id`);
  return rows.length > 0;
}

// Jalankan satu tugas oleh agent; hasil masuk papan tugas + notifikasi Telegram.
async function runAgentTask(company: any, task: any, agent: any, requester: any) {
  await db(`tasks?id=eq.${task.id}`, { method: "PATCH",
    body: JSON.stringify({ status: "doing", run_error: "" }) });
  try {
    const { reply } = await callCompanyAi(company.id, [
      { role: "system", content: agentSystem(agent) },
      { role: "user", content: task.title },
    ]);
    const [done] = await db(`tasks?id=eq.${task.id}`, { method: "PATCH",
      body: JSON.stringify({ status: "done", result: reply.slice(0, 8000),
        run_error: "", completed_at: new Date().toISOString() }) });
    await notify(company.telegram_group_chat_id,
      `🤖 ${agent.name} menyelesaikan tugas: ${task.title}`);
    if (requester?.telegram_id)
      await notify(requester.telegram_id,
        `🤖 Tugas "${task.title}" selesai oleh ${agent.name}. Hasilnya ada di papan tugas.`);
    await log(company.id, requester?.id ?? null, "agent_task_done");
    return done;
  } catch (e) {
    const raw = String((e as Error)?.message ?? e);
    // Batas harian tampil sebagai pesan jelas di papan tugas, bukan kode.
    const msg = (raw.startsWith("AI_DAILY_LIMIT_REACHED")
      ? aiLimitMessage(raw.split(":")[1] ?? "")
      : raw).slice(0, 300);
    await db(`tasks?id=eq.${task.id}`, { method: "PATCH",
      body: JSON.stringify({ status: "todo", run_error: msg }) });
    await log(company.id, requester?.id ?? null, "agent_task_failed");
    throw e;
  }
}
function tzOffsetMinutes(tz: string, date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz,
      hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(date);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"),
      get("hour"), get("minute"), get("second"));
    return Math.round((asUtc - date.getTime()) / 60000);
  } catch { return 420; }
}
function nextRunAt(s: any, fromMs: number, tz: string): string {
  if (s.frequency === "interval") {
    const h = Math.min(168, Math.max(1, Number(s.interval_hours) || 24));
    return new Date(fromMs + h * 3600 * 1000).toISOString();
  }
  const [hh, mm] = String(s.daily_time || "09:00").split(":").map(Number);
  const off = tzOffsetMinutes(tz, new Date(fromMs));
  const local = new Date(fromMs + off * 60000);
  let target = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(),
    local.getUTCDate(), hh || 0, mm || 0) - off * 60000;
  if (target <= fromMs) target += 24 * 3600 * 1000;
  return new Date(target).toISOString();
}
async function runDueSchedules() {
  const due = await q("agent_schedules",
    `enabled=eq.true&next_run_at=lte.${new Date().toISOString()}&order=next_run_at.asc&limit=20&select=*`);
  const results: any[] = [];
  for (const s of due) {
    const company = (await q("companies", `id=eq.${s.company_id}&select=*`))[0];
    if (!company) continue;
    let status = "done";
    try {
      const agent = await findAgent(s.company_id, s.agent_client_key);
      const divs = await q("divisions",
        `company_id=eq.${s.company_id}&client_key=eq.ai&select=id`);
      const [task] = await db("tasks", { method: "POST", body: JSON.stringify({
        company_id: s.company_id,
        client_key: `sched-${s.id}-${Date.now()}`,
        division_id: divs[0]?.id ?? null, title: s.prompt.slice(0, 200),
        assignee_name: agent.name, assignee_client_key: agent.client_key,
        status: "todo",
      }) });
      await runAgentTask(company, task, agent, null);
    } catch (e) { status = "failed:" + String((e as Error)?.message ?? e).slice(0, 160); }
    await db(`agent_schedules?id=eq.${s.id}`, { method: "PATCH", body: JSON.stringify({
      last_run_at: new Date().toISOString(), last_status: status,
      next_run_at: nextRunAt(s, Date.now(), company.timezone || "Asia/Jakarta"),
    }) });
    results.push({ schedule_id: s.id, status });
  }
  return results;
}

/* ---------- Tahap 4: musik, dekorasi, Operator Web ---------- */
const MUSIC_BUCKET = "virtual-office-music";
const MUSIC_MAX = 10 * 1024 * 1024;
async function storageSignedUrl(path: string, expiresIn = 3600): Promise<string> {
  const res = await fetch(
    `${SUPABASE_URL}/storage/v1/object/sign/${MUSIC_BUCKET}/${path}`,
    { method: "POST", headers: { apikey: SERVICE_KEY,
        authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ expiresIn }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.signedURL) return "";
  return `${SUPABASE_URL}/storage/v1${data.signedURL}`;
}
async function musicTracks(companyId: string) {
  const rows = await q("music_tracks",
    `company_id=eq.${companyId}&order=created_at.asc&select=id,title,size_bytes,storage_path,created_at`);
  const out = [];
  for (const r of rows) out.push({ id: r.id, title: r.title,
    size_bytes: r.size_bytes, url: await storageSignedUrl(r.storage_path) });
  return out;
}
const DECOR_PRESETS = ["standar", "hangat", "minimal", "ceria"];
function normalizeDecor(input: any) {
  const out: Record<string, any> = {};
  for (const [room, cfg] of Object.entries(input ?? {})) {
    if (!cfg || typeof cfg !== "object") continue;
    const c: any = cfg;
    if (!CLIENT_KEY_RE.test(String(room))) continue;
    out[String(room)] = {
      preset: DECOR_PRESETS.includes(c.preset) ? c.preset : "standar",
      wall: /^#[0-9a-f]{6}$/i.test(c.wall ?? "") ? c.wall : "",
      accent: /^#[0-9a-f]{6}$/i.test(c.accent ?? "") ? c.accent : "",
    };
  }
  return out;
}
function validateOperatorSite(payload: any) {
  const name = String(payload.name ?? "").trim();
  if (!name) throw new Error("SITE_NAME_REQUIRED");
  let u: URL;
  try { u = new URL(String(payload.url ?? "").trim()); }
  catch { throw new Error("SITE_URL_INVALID"); }
  if (u.protocol !== "https:" || u.username || u.password)
    throw new Error("SITE_URL_INVALID");
  // Hanya label akun; kata sandi tidak pernah diterima/disimpan.
  return { name: name.slice(0, 80), url: u.toString(),
    account_label: String(payload.account_label ?? "").trim().slice(0, 80) };
}
async function requireWorker(companyId: string, secret: string) {
  if (!companyId || !secret) throw new Error("WORKER_SECRET_INVALID");
  const row = (await q("company_worker_secrets",
    `company_id=eq.${companyId}&select=secret_hash`))[0];
  if (!row || !timingSafeEqual(row.secret_hash, await sha256Hex(secret)))
    throw new Error("WORKER_SECRET_INVALID");
}
async function workerHeartbeat(companyId: string, workerName: string) {
  await db("company_worker_status?on_conflict=company_id", {
    method: "POST",
    headers: { prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({ company_id: companyId,
      worker_name: String(workerName || "worker").slice(0, 80),
      last_seen_at: new Date().toISOString() }),
  }).catch(() => {});
}

// State perusahaan dalam bentuk yang dipakai frontend Tahap 1.
async function myCompanies(tid: number) {
  const rows = await q("members",
    `telegram_id=eq.${tid}&status=eq.active&select=role,status,companies(id,slug,name)`);
  return rows.filter((m: any) => m.companies).map((m: any) => ({
    id: m.companies.id, slug: m.companies.slug, name: m.companies.name,
    role: m.role, status: m.status,
  }));
}

async function companyState(company: any, me: any) {
  const cid = company.id;
  // attendance_today harus benar-benar hari ini menurut zona waktu
  // perusahaan (sama seperti vo_clock), bukan catatan terakhir.
  // Tanpa filter ini, absensi kemarin yang sudah lengkap membuat
  // tombol Absen Masuk di dashboard tampil "selesai" dan terkunci
  // keesokan harinya.
  let workDate: string;
  try {
    workDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: company.timezone || "Asia/Jakarta",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
  } catch {
    workDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
  }
  const [divs, emps, tasks, anns, members, attendance, aiRow, schedules,
    decorRows, sites, jobs, workerStatus, tracks, chatRows, aiUsageRows] = await Promise.all([
    q("divisions", `company_id=eq.${cid}&order=sort.asc&select=*`),
    q("employees", `company_id=eq.${cid}&archived_at=is.null&order=created_at.asc&select=*`),
    q("tasks", `company_id=eq.${cid}&order=created_at.desc&select=*`),
    q("announcements", `company_id=eq.${cid}&order=created_at.asc&select=*`),
    q("members", `company_id=eq.${cid}&order=created_at.asc&select=id,telegram_id,telegram_username,display_name,role,status`),
    q("attendance", `company_id=eq.${cid}&member_id=eq.${me.id}&work_date=eq.${workDate}&limit=1&select=*`),
    // Hanya provider+model untuk status; key/ciphertext tidak pernah keluar.
    q("company_ai_secrets", `company_id=eq.${cid}&select=provider,model`),
    q("agent_schedules", `company_id=eq.${cid}&order=created_at.asc&select=id,agent_client_key,title,prompt,frequency,interval_hours,daily_time,enabled,next_run_at,last_run_at,last_status`),
    q("room_decor", `company_id=eq.${cid}&select=room_client_key,preset,wall_color,accent_color`),
    q("operator_sites", `company_id=eq.${cid}&order=created_at.asc&select=id,name,url,account_label`),
    q("operator_jobs", `company_id=eq.${cid}&order=created_at.desc&limit=50&select=id,task_id,site_id,agent_client_key,instruction,status,claimed_by,result,error,created_at,finished_at`),
    q("company_worker_status", `company_id=eq.${cid}&select=worker_name,last_seen_at`),
    musicTracks(cid),
    // Riwayat chat umum: 100 pesan terakhir, ditampilkan urut lama -> baru.
    q("chat_messages", `company_id=eq.${cid}&order=created_at.desc&limit=100&select=id,sender_name,sender_client_key,mention_client_key,body,created_at`),
    // Pemakaian jawaban AI hari ini (zona waktu perusahaan). catch agar
    // bootstrap tidak ikut gagal bila migrasi batas AI belum terpasang.
    q("company_ai_usage", `company_id=eq.${cid}&usage_date=eq.${workDate}&limit=1&select=reply_count,usage_date`).catch(() => []),
  ]);
  const decor: Record<string, any> = {};
  for (const d of decorRows)
    decor[d.room_client_key] = { preset: d.preset, wall: d.wall_color, accent: d.accent_color };
  const workerSeen = workerStatus[0]?.last_seen_at ?? null;
  const divKey = new Map(divs.map((d: any) => [d.id, d.client_key]));
  return {
    company: { id: cid, slug: company.slug, name: company.name, color: company.color,
      timezone: company.timezone, telegram_group_chat_id: company.telegram_group_chat_id,
      google_drive_url: company.google_drive_url ?? "",
      meeting_whatsapp_url: company.meeting_whatsapp_url ?? "",
      meeting_telegram_url: company.meeting_telegram_url ?? "",
      meeting_zoom_url: company.meeting_zoom_url ?? "",
      ai_daily_limit: company.ai_daily_limit ?? 100 },
    ai: { ...aiStatus(aiRow[0]),
      daily_limit: company.ai_daily_limit ?? 100,
      used_today: aiUsageRows[0]?.reply_count ?? 0,
      usage_date: workDate },
    agent_schedules: schedules,
    music_tracks: tracks,
    operator_sites: sites,
    operator_jobs: jobs,
    worker_connected: !!workerSeen &&
      Date.now() - Date.parse(workerSeen) < 2 * 60 * 1000,
    worker_name: workerStatus[0]?.worker_name ?? "",
    me: { member_id: me.id, role: me.role, status: me.status, telegram_id: me.telegram_id,
      employee_client_key: emps.find((e: any) => e.member_id === me.id)?.client_key ?? "",
      employee_name: emps.find((e: any) => e.member_id === me.id)?.name ?? "" },
    members,
    attendance_today: attendance[0] ?? null,
    chat_messages: [...chatRows].reverse().map((m: any) => ({
      id: m.id, from: m.sender_name, text: m.body,
      sender_client_key: m.sender_client_key ?? "",
      mention_client_key: m.mention_client_key ?? "",
      at: Date.parse(m.created_at),
    })),
    state: {
      company: company.name, color: company.color,
      divisions: divs.map((d: any) => ({ id: d.client_key, name: d.name, color: d.color })),
      employees: emps.map((e: any) => ({
        id: e.client_key, name: e.name, role: e.role_title,
        div: divKey.get(e.division_id) ?? (e.is_agent ? (e.agent_kind === "operator" ? "operator" : "ai") : (divs[0]?.client_key ?? "ho")),
        theme: e.avatar_theme, gender: e.gender ?? "laki",
        color: e.avatar_color, status: e.presence_status,
        task: e.current_task, wa: e.whatsapp, tg: e.telegram_username, email: e.email,
        is_agent: e.is_agent, agent_kind: e.agent_kind ?? "assistant", instructions: e.agent_instructions ?? "",
        accessory: e.accessory ?? "none", bound: !!e.member_id,
        member_id: e.member_id ?? "",
      })),
      tasks: tasks.map((t: any) => ({
        id: t.client_key, title: t.title,
        div: divKey.get(t.division_id) ?? (divs[0]?.client_key ?? "ho"),
        assignee: t.assignee_name, assigneeId: t.assignee_client_key ?? "",
        status: t.status, result: t.result ?? "", run_error: t.run_error ?? "",
        kind: t.kind ?? "normal", operator_status: t.operator_status ?? "",
        operator_site_id: t.operator_site_id ?? "",
      })),
      decor,
      announcements: anns.map((a: any) => ({
        id: a.client_key, text: a.body, at: Date.parse(a.created_at),
      })),
    },
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method === "GET") return json({ ok: true, service: "virtual-office-api" });
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: "SERVER_NOT_CONFIGURED" }, 500);

  try {
    const { initData, action, payload = {} } = await req.json();
    // Pemicu jadwal server: pg_cron/pg_net atau cron eksternal, tanpa Telegram.
    if (action === "run_due_schedules" &&
        CRON_SECRET && timingSafeEqual(req.headers.get("x-vo-cron-secret") ?? "", CRON_SECRET))
      return json({ ok: true, results: await runDueSchedules() });
    // Worker browser eksternal Operator Web: secret khusus perusahaan,
    // bukan initData Telegram. Tanpa worker, tugas tetap antre (queued).
    if (["worker_ping", "worker_claim", "worker_complete", "worker_fail"]
        .includes(action)) {
      const cid = String(payload.company_id ?? "");
      await requireWorker(cid, req.headers.get("x-vo-worker-secret") ?? "");
      const workerName = String(payload.worker_name ?? "worker").slice(0, 80);
      if (action === "worker_ping") {
        await workerHeartbeat(cid, workerName);
        return json({ ok: true });
      }
      if (action === "worker_claim") {
        const claimed = await rpc("vo_claim_operator_job",
          { p_company_id: cid, p_worker_name: workerName });
        const job = Array.isArray(claimed) ? claimed[0] : claimed;
        if (!job) return json({ ok: true, job: null });
        const site = job.site_id
          ? (await q("operator_sites", `id=eq.${job.site_id}&select=name,url,account_label`))[0]
          : null;
        return json({ ok: true, job: { id: job.id, instruction: job.instruction,
          agent_client_key: job.agent_client_key, site } });
      }
      const job = (await q("operator_jobs",
        `id=eq.${payload.job_id}&company_id=eq.${cid}&select=*`))[0];
      if (!job) throw new Error("JOB_NOT_FOUND");
      if (job.status !== "running") throw new Error("JOB_NOT_RUNNING");
      const done = action === "worker_complete";
      const result = String(payload.result ?? "").slice(0, 8000);
      const error = String(payload.error ?? "Worker gagal").slice(0, 500);
      await db(`operator_jobs?id=eq.${job.id}`, { method: "PATCH",
        body: JSON.stringify({ status: done ? "done" : "failed",
          result: done ? result : job.result, error: done ? "" : error,
          heartbeat_at: new Date().toISOString(),
          finished_at: new Date().toISOString() }) });
      await db(`tasks?id=eq.${job.task_id}`, { method: "PATCH",
        body: JSON.stringify({ status: done ? "done" : "todo",
          operator_status: done ? "done" : "failed",
          result: done ? result : "", run_error: done ? "" : error,
          completed_at: done ? new Date().toISOString() : null }) });
      await workerHeartbeat(cid, workerName);
      const company = (await q("companies",
        `id=eq.${cid}&select=telegram_group_chat_id`))[0];
      await notify(company?.telegram_group_chat_id, done
        ? `🖥️ Tugas Operator Web selesai: ${job.instruction.slice(0, 120)}`
        : `⚠️ Tugas Operator Web gagal: ${job.instruction.slice(0, 120)}`);
      await log(cid, null, done ? "operator_job_done" : "operator_job_failed");
      return json({ ok: true, job_id: job.id, status: done ? "done" : "failed" });
    }
    const { user, startParam } = await validateInitData(String(initData ?? ""));
    const tid = user.id;

    switch (action) {
      case "bootstrap": {
        // Undangan dari start_param bot (t.me/<bot>?startapp=invite_<kode>) atau payload.
        const inviteCode = String(payload.invite_code ??
          (startParam.startsWith("invite_") ? startParam.slice(7) : ""));
        if (inviteCode) {
          const codeHash = await sha256Hex(inviteCode);
          const inv = (await q("invites", `code_hash=eq.${codeHash}&select=company_id,employee_id`))[0];
          if (inv) {
            // Revisi 5: link undangan per karyawan langsung mengikat akun
            // ke avatar karyawan dan aktif tanpa input kode/persetujuan.
            // RPC idempoten untuk orang yang sama (B5), jadi aman dipanggil
            // juga saat Coba Lagi; undangan umum lama tetap pending.
            const accepted = await rpc("vo_accept_invite", {
              p_code_hash: codeHash, p_telegram_id: tid,
              p_username: user.username ?? null, p_display_name: displayName(user),
            });
            if (accepted.status === "pending") {
              const admins = await q("members",
                `company_id=eq.${accepted.company_id}&status=eq.active&role=in.(ho,admin)&select=telegram_id`);
              for (const a of admins)
                await notify(a.telegram_id, `👋 ${displayName(user)} meminta bergabung ke Virtual Office. Setujui di menu Pengaturan.`);
            }
          }
        }
        const mine = await q("members",
          `telegram_id=eq.${tid}&select=*,companies(*)`);
        const wanted = (payload.company_slug
          ? mine.find((m: any) => m.companies?.slug === payload.company_slug)
          : null) ?? mine.find((m: any) => m.status === "active") ?? mine[0];
        if (!wanted) return json({ ok: true, needs_company: true, user: { id: tid, username: user.username } });
        if (wanted.status !== "active")
          return json({ ok: true, pending: true, company: { slug: wanted.companies.slug, name: wanted.companies.name } });
        return json({ ok: true, ...(await companyState(wanted.companies, wanted)), my_companies: await myCompanies(tid) });
      }

      case "create_company": {
        const name = String(payload.name ?? "").trim();
        if (!name) throw new Error("NAME_REQUIRED");
        let slug = slugify(String(payload.slug ?? name));
        for (let i = 0; ; i++) {
          try {
            const created = await rpc("vo_create_company", {
              p_slug: i ? `${slug}-${i + 1}` : slug, p_name: name,
              p_telegram_id: tid, p_username: user.username ?? null,
              p_display_name: displayName(user),
            });
            const company = (await q("companies", `id=eq.${created.company_id}&select=*`))[0];
            const me = await membership(created.company_id, tid);
            return json({ ok: true, ...(await companyState(company, me)), my_companies: await myCompanies(tid) });
          } catch (e) {
            if (String(e).includes("companies_slug_key") && i < 5) continue;
            throw e;
          }
        }
      }

      case "transfer_admin": {
        // Ganti admin/HO: hanya HO/admin aktif, penerima anggota aktif
        // perusahaan yang sama. Penerima dinaikkan dulu, baru pengirim
        // diturunkan, agar perusahaan tidak pernah tanpa admin.
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const targetId = String(payload.member_id ?? "");
        if (!targetId || targetId === me.id) throw new Error("TRANSFER_TARGET_INVALID");
        const target = (await q("members",
          `id=eq.${targetId}&company_id=eq.${payload.company_id}&select=*`))[0];
        if (!target || target.status !== "active")
          throw new Error("TRANSFER_TARGET_NOT_ACTIVE_MEMBER");
        const newRole = me.role === "ho" ? "ho" : "admin";
        await db(`members?id=eq.${target.id}&company_id=eq.${payload.company_id}`,
          { method: "PATCH", body: JSON.stringify({ role: newRole }) });
        const leave = payload.leave === true;
        await db(`members?id=eq.${me.id}&company_id=eq.${payload.company_id}`,
          { method: "PATCH", body: JSON.stringify(
            leave ? { role: "employee", status: "archived" } : { role: "employee" }) });
        if (leave)
          await db(`employees?company_id=eq.${payload.company_id}&member_id=eq.${me.id}`,
            { method: "PATCH", body: JSON.stringify({ archived_at: new Date().toISOString() }) });
        await log(payload.company_id, me.id, "admin_transferred");
        await notify(target.telegram_id,
          `👑 Kamu sekarang ${newRole === "ho" ? "HO" : "admin"} Virtual Office.`);
        if (leave)
          return json({ ok: true, left: true, my_companies: await myCompanies(tid) });
        const company = (await q("companies", `id=eq.${payload.company_id}&select=*`))[0];
        const meNow = await membership(payload.company_id, tid);
        return json({ ok: true, ...(await companyState(company, meNow)),
          my_companies: await myCompanies(tid) });
      }

      case "create_invite": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        // Revisi 4: undangan per karyawan. Data karyawan dibuat dulu,
        // lalu link digenerate untuk karyawan itu saja.
        let employeeId: string | null = null;
        let employeeName = "";
        if (payload.employee_client_key) {
          const key = validClientKey(payload.employee_client_key);
          const emp = (await q("employees",
            `company_id=eq.${payload.company_id}&client_key=eq.${encodeURIComponent(key)}&archived_at=is.null&select=id,name,is_agent,member_id`))[0];
          if (!emp || emp.is_agent) throw new Error("EMPLOYEE_NOT_FOUND");
          if (emp.member_id) throw new Error("EMPLOYEE_ALREADY_BOUND");
          employeeId = emp.id; employeeName = emp.name;
          // Link lama yang belum terpakai untuk karyawan ini dicabut,
          // supaya hanya satu link aktif per karyawan.
          await db(`invites?company_id=eq.${payload.company_id}&employee_id=eq.${emp.id}&used_at=is.null&revoked_at=is.null`,
            { method: "PATCH", body: JSON.stringify({ revoked_at: new Date().toISOString() }) });
        }
        const code = crypto.randomUUID().replace(/-/g, "") +
          crypto.randomUUID().replace(/-/g, "").slice(0, 8);
        const [invite] = await db("invites", {
          method: "POST",
          body: JSON.stringify({
            company_id: payload.company_id, code_hash: await sha256Hex(code),
            created_by: me.id, employee_id: employeeId,
            expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
          }),
        });
        await log(payload.company_id, me.id, "invite_created");
        // Kode mentah hanya dikembalikan sekali ini; database menyimpan hash-nya.
        return json({ ok: true, invite_code: code, expires_at: invite.expires_at,
          employee_name: employeeName });
      }

      case "approve_member": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const [member] = await db(
          `members?id=eq.${payload.member_id}&company_id=eq.${payload.company_id}`,
          { method: "PATCH", body: JSON.stringify({
            status: payload.approve ? "active" : "archived",
            approved_by: me.id, approved_at: new Date().toISOString(),
          }) },
        );
        if (!member) throw new Error("MEMBER_NOT_FOUND");
        if (payload.approve) {
          const divs = await q("divisions",
            `company_id=eq.${payload.company_id}&order=sort.asc&limit=1&select=id`);
          await db("employees?on_conflict=company_id,client_key", {
            method: "POST",
            headers: { prefer: "resolution=merge-duplicates,return=representation" },
            body: JSON.stringify({
              company_id: payload.company_id, client_key: `emp-${member.id}`,
              member_id: member.id, division_id: divs[0]?.id ?? null,
              name: member.display_name || member.telegram_username || "Karyawan",
              telegram_username: member.telegram_username ?? "",
              presence_status: "online", archived_at: null,
            }),
          });
          await notify(member.telegram_id, "✅ Kamu sudah disetujui masuk Virtual Office.");
        }
        await log(payload.company_id, me.id, payload.approve ? "member_approved" : "member_archived");
        return json({ ok: true, member });
      }

      case "archive_member": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        await db(`members?id=eq.${payload.member_id}&company_id=eq.${payload.company_id}`,
          { method: "PATCH", body: JSON.stringify({ status: "archived" }) });
        await db(`employees?company_id=eq.${payload.company_id}&member_id=eq.${payload.member_id}`,
          { method: "PATCH", body: JSON.stringify({ archived_at: new Date().toISOString() }) });
        await log(payload.company_id, me.id, "member_archived");
        return json({ ok: true });
      }

      case "clock": {
        const me = await requireActive(payload.company_id, tid);
        const result = await rpc("vo_clock", {
          p_company_id: payload.company_id, p_member_id: me.id,
        });
        return json({ ok: true, attendance: result });
      }

      // Catatan absensi semua karyawan per tanggal. Semua anggota aktif boleh
      // melihat (konsep kontak terbuka perusahaan); bukan anggota ditolak.
      case "list_attendance": {
        await requireActive(payload.company_id, tid);
        const cid = payload.company_id;
        const days = Math.min(92, Math.max(1, Number(payload.days ?? 30) || 30));
        const since = new Date(Date.now() - (days - 1) * 86400000)
          .toISOString().slice(0, 10);
        const [rows, mems] = await Promise.all([
          q("attendance", `company_id=eq.${cid}&work_date=gte.${since}&order=work_date.desc,clock_in_at.asc&limit=1000&select=member_id,work_date,clock_in_at,clock_out_at`),
          q("members", `company_id=eq.${cid}&select=id,display_name,telegram_username,role,status`),
        ]);
        const boundEmps = await q("employees",
          `company_id=eq.${cid}&member_id=not.is.null&select=member_id,name`);
        const empName = new Map(boundEmps.map((e: any) => [e.member_id, e.name]));
        const nameOf = new Map(mems.map((m: any) => [m.id,
          empName.get(m.id) || m.display_name || m.telegram_username || "Karyawan"]));
        return json({ ok: true, days, records: rows.map((r: any) => ({
          name: nameOf.get(r.member_id) ?? "Karyawan",
          work_date: r.work_date, clock_in_at: r.clock_in_at,
          clock_out_at: r.clock_out_at,
        })) });
      }

      // Riwayat chat umum (muat ulang saat tab Chat dibuka).
      case "list_chat": {
        await requireActive(payload.company_id, tid);
        const rows = await q("chat_messages",
          `company_id=eq.${payload.company_id}&order=created_at.desc&limit=100&select=id,sender_name,sender_client_key,mention_client_key,body,created_at`);
        return json({ ok: true, chat_messages: [...rows].reverse().map((m: any) => ({
          id: m.id, from: m.sender_name, text: m.body,
          sender_client_key: m.sender_client_key ?? "",
          mention_client_key: m.mention_client_key ?? "",
          at: Date.parse(m.created_at),
        })) });
      }

      // Kirim pesan chat umum: nama pengirim dari data anggota server
      // (tidak bisa dipalsukan klien), isi dibatasi 500 karakter.
      case "send_chat": {
        const me = await requireActive(payload.company_id, tid);
        const body = String(payload.text ?? "").trim().slice(0, 500);
        if (!body) throw new Error("CHAT_TEXT_REQUIRED");
        // Revisi 6: identitas chat dari avatar yang terikat ke akun ini,
        // bukan pilihan klien. Tanpa ikatan, kunci pengirim dikosongkan.
        const boundEmp = (await q("employees",
          `company_id=eq.${payload.company_id}&member_id=eq.${me.id}&archived_at=is.null&select=client_key,name`))[0];
        const senderKey = boundEmp?.client_key ?? "";
        const mentionKey = validClientKeyOrEmpty(payload.mention_client_key);
        // Kunci avatar harus karyawan perusahaan ini; selain itu dikosongkan.
        const keys = [mentionKey].filter(Boolean);
        let validKeys = new Set<string>();
        if (keys.length) {
          const emps = await q("employees",
            `company_id=eq.${payload.company_id}&client_key=in.(${inList(keys)})&select=client_key`);
          validKeys = new Set(emps.map((e: any) => e.client_key));
        }
        const [msg] = await db("chat_messages", {
          method: "POST",
          body: JSON.stringify({
            company_id: payload.company_id, member_id: me.id,
            sender_name: (boundEmp?.name || me.display_name || me.telegram_username || "Karyawan").slice(0, 80),
            sender_client_key: senderKey,
            mention_client_key: validKeys.has(mentionKey) ? mentionKey : "",
            body,
          }),
        });
        return json({ ok: true, message: {
          id: msg.id, from: msg.sender_name, text: msg.body,
          sender_client_key: msg.sender_client_key,
          mention_client_key: msg.mention_client_key,
          at: Date.parse(msg.created_at),
        } });
      }

      // Revisi 8: karyawan mengedit avatar/data/aksesorisnya sendiri.
      // Hanya baris karyawan yang terikat ke akun ini yang boleh diubah.
      case "update_my_employee": {
        const me = await requireActive(payload.company_id, tid);
        const emp = (await q("employees",
          `company_id=eq.${payload.company_id}&member_id=eq.${me.id}&archived_at=is.null&select=id,client_key,is_agent`))[0];
        if (!emp || emp.is_agent) throw new Error("EMPLOYEE_NOT_BOUND");
        const d = payload.employee ?? {};
        const patch: Record<string, unknown> = {};
        if (d.name) patch.name = String(d.name).slice(0, 80);
        if (d.role !== undefined) patch.role_title = String(d.role).slice(0, 80);
        if (["manusia","anak","pet","monster"].includes(d.theme)) patch.avatar_theme = d.theme;
        if (d.gender) patch.gender = d.gender === "perempuan" ? "perempuan" : "laki";
        if (/^#[0-9a-f]{6}$/i.test(d.color ?? "")) patch.avatar_color = d.color;
        if (["online","sibuk","istirahat","offline"].includes(d.status)) patch.presence_status = d.status;
        if (d.task !== undefined) patch.current_task = String(d.task).slice(0, 200);
        if (d.wa !== undefined) patch.whatsapp = String(d.wa).slice(0, 30);
        if (d.tg !== undefined) patch.telegram_username = String(d.tg).replace(/^@/, "").slice(0, 40);
        if (d.email !== undefined) patch.email = String(d.email).slice(0, 120);
        if (["none","topi","kacamata","headphone","mahkota","pita","bintang"].includes(d.accessory))
          patch.accessory = d.accessory;
        if (!Object.keys(patch).length) throw new Error("NOTHING_TO_UPDATE");
        await db(`employees?id=eq.${emp.id}`, { method: "PATCH", body: JSON.stringify(patch) });
        await log(payload.company_id, me.id, "my_employee_updated");
        return json({ ok: true, employee_client_key: emp.client_key });
      }

      // Sinkronisasi state frontend. Divisi/karyawan/perusahaan: admin saja.
      // Tugas/pengumuman: anggota active. Batas gratis ditegakkan trigger SQL.
      case "sync_state": {
        const me = await requireActive(payload.company_id, tid);
        const cid = payload.company_id;
        const s = payload.state ?? {};
        if (isAdmin(me)) {
          if (s.company || s.color)
            await db(`companies?id=eq.${cid}`, { method: "PATCH", body: JSON.stringify({
              ...(s.company ? { name: String(s.company).slice(0, 80) } : {}),
              ...(s.color ? { color: s.color } : {}),
              ...(payload.timezone ? { timezone: payload.timezone } : {}),
              ...(payload.telegram_group_chat_id !== undefined
                ? { telegram_group_chat_id: payload.telegram_group_chat_id } : {}),
            }) });
          const divRows = (s.divisions ?? []).map((d: any, i: number) => ({
            company_id: cid, client_key: validClientKey(d.id), name: String(d.name).slice(0, 60),
            color: d.color ?? "#0ea5e9", sort: i,
          }));
          if (divRows.length)
            await db("divisions?on_conflict=company_id,client_key", {
              method: "POST",
              headers: { prefer: "resolution=merge-duplicates,return=representation" },
              body: JSON.stringify(divRows),
            });
          const divs = await q("divisions", `company_id=eq.${cid}&select=id,client_key`);
          const divId = new Map(divs.map((d: any) => [d.client_key, d.id]));
          // Jenis karyawan lama dipertahankan: sinkronisasi tidak boleh
          // mengubah manusia terhubung menjadi AI atau sebaliknya.
          const existingEmps = await q("employees",
            `company_id=eq.${cid}&select=client_key,is_agent,agent_kind`);
          const existingByKey = new Map<string, any>(existingEmps.map((e: any) =>
            [e.client_key, e]));
          const empRows = (s.employees ?? []).map((e: any) => {
            const prev = existingByKey.get(validClientKey(e.id));
            const isAgent = prev ? !!prev.is_agent : !!e.is_agent;
            const agentKind = prev
              ? (prev.agent_kind === "operator" ? "operator" : "assistant")
              : (e.agent_kind === "operator" ? "operator" : "assistant");
            return {
            company_id: cid, client_key: validClientKey(e.id),
            // Karyawan AI tinggal di divisinya sendiri (bisa divisi kerja
            // biasa), tidak lagi dipaksa ke Ruang Asisten AI.
            division_id: divId.get(e.div) ??
              divId.get(isAgent ? (agentKind === "operator" ? "operator" : "ai") : "ho") ?? null,
            name: String(e.name).slice(0, 80), role_title: String(e.role ?? ""),
            avatar_theme: ["manusia", "anak", "pet", "monster"].includes(e.theme) ? e.theme : "manusia",
            gender: e.gender === "perempuan" ? "perempuan" : "laki",
            agent_instructions: isAgent
              ? String(e.instructions ?? "").slice(0, 2000) : "",
            avatar_color: e.color ?? "#2563eb",
            presence_status: ["online", "sibuk", "istirahat", "offline"].includes(e.status) ? e.status : "offline",
            current_task: String(e.task ?? ""),
            // Karyawan AI tanpa WA/Telegram/email.
            whatsapp: isAgent ? "" : String(e.wa ?? ""),
            telegram_username: isAgent ? "" : String(e.tg ?? "").replace(/^@/, ""),
            email: isAgent ? "" : String(e.email ?? ""),
            is_agent: isAgent, agent_kind: agentKind,
            accessory: ["none","topi","kacamata","headphone","mahkota","pita","bintang"].includes(e.accessory) ? e.accessory : "none",
            archived_at: null,
            };
          });
          if (empRows.length)
            await db("employees?on_conflict=company_id,client_key", {
              method: "POST",
              headers: { prefer: "resolution=merge-duplicates,return=representation" },
              body: JSON.stringify(empRows),
            });
          // B3: hanya karyawan/divisi yang dikenal klien dan kini hilang
          // dari daftarnya yang diarsipkan/dihapus. Record yang belum
          // dikenal klien (baru dibuat orang lain) tidak disentuh.
          const goneEmp = missingKnown(knownKeys(payload.known?.employees),
            empRows.map((e: any) => e.client_key));
          if (goneEmp.length)
            await db(`employees?company_id=eq.${cid}&archived_at=is.null&client_key=in.(${inList(goneEmp)})`,
              { method: "PATCH", body: JSON.stringify({ archived_at: new Date().toISOString() }) });
          const goneDiv = missingKnown(knownKeys(payload.known?.divisions),
            divRows.map((d: any) => d.client_key))
            .filter((k) => !["meeting", "ai", "operator"].includes(k));
          if (goneDiv.length)
            // Ruang Rapat + Asisten AI + Operator Web tidak pernah ikut terhapus.
            await db(`divisions?company_id=eq.${cid}&client_key=in.(${inList(goneDiv)})`,
              { method: "DELETE" });
        }
        if (isAdmin(me) && s.decor) {
          const decor = normalizeDecor(s.decor);
          const rows = Object.entries(decor).map(([room, cfg]: any) => ({
            company_id: cid, room_client_key: room, preset: cfg.preset,
            wall_color: cfg.wall, accent_color: cfg.accent,
            updated_by: me.id, updated_at: new Date().toISOString(),
          }));
          if (rows.length)
            await db("room_decor?on_conflict=company_id,room_client_key", {
              method: "POST",
              headers: { prefer: "resolution=merge-duplicates,return=representation" },
              body: JSON.stringify(rows),
            });
        }
        const divs = await q("divisions", `company_id=eq.${cid}&select=id,client_key`);
        const divId = new Map(divs.map((d: any) => [d.client_key, d.id]));
        const taskRows = (s.tasks ?? []).map((t: any) => ({
          company_id: cid, client_key: validClientKey(t.id), division_id: divId.get(t.div) ?? null,
          title: String(t.title).slice(0, 200), assignee_name: String(t.assignee ?? ""),
          assignee_client_key: validClientKeyOrEmpty(t.assigneeId),
          status: ["todo", "doing", "done"].includes(t.status) ? t.status : "todo",
          created_by: me.id,
        }));
        if (taskRows.length)
          await db("tasks?on_conflict=company_id,client_key", {
            method: "POST",
            headers: { prefer: "resolution=ignore-duplicates,return=representation" },
            body: JSON.stringify(taskRows),
          });
        // Status tugas boleh berubah: perbarui yang sudah ada.
        for (const t of taskRows)
          // Tugas Operator Web statusnya milik antrean worker, bukan klien.
          await db(`tasks?company_id=eq.${cid}&client_key=eq.${encodeURIComponent(t.client_key)}&kind=neq.operator`,
            { method: "PATCH", body: JSON.stringify({ status: t.status, title: t.title }) });
        const annRows = (s.announcements ?? []).map((a: any) => ({
          company_id: cid, client_key: validClientKey(a.id),
          body: String(a.text).slice(0, 1000), created_by: me.id,
        }));
        let newAnn: any[] = [];
        if (annRows.length)
          newAnn = await db("announcements?on_conflict=company_id,client_key", {
            method: "POST",
            headers: { prefer: "resolution=ignore-duplicates,return=representation" },
            body: JSON.stringify(annRows),
          });
        // B3: hapus hanya tugas/pengumuman yang dikenal klien lalu hilang
        // dari daftarnya. Non-admin hanya boleh menghapus miliknya sendiri;
        // admin boleh menghapus yang dikenalnya. Tanpa daftar known dari
        // klien, tidak ada yang dihapus.
        const goneTask = missingKnown(knownKeys(payload.known?.tasks),
          taskRows.map((x: any) => x.client_key));
        if (goneTask.length) {
          let deletable = goneTask;
          if (!isAdmin(me)) {
            const rows = await q("tasks",
              `company_id=eq.${cid}&client_key=in.(${inList(goneTask)})&select=client_key,created_by`);
            deletable = rows.filter((r: any) => r.created_by === me.id)
              .map((r: any) => r.client_key);
          }
          if (deletable.length)
            await db(`tasks?company_id=eq.${cid}&client_key=in.(${inList(deletable)})`,
              { method: "DELETE" });
        }
        const goneAnn = missingKnown(knownKeys(payload.known?.announcements),
          annRows.map((x: any) => x.client_key));
        if (goneAnn.length) {
          let deletable = goneAnn;
          if (!isAdmin(me)) {
            const rows = await q("announcements",
              `company_id=eq.${cid}&client_key=in.(${inList(goneAnn)})&select=client_key,created_by`);
            deletable = rows.filter((r: any) => r.created_by === me.id)
              .map((r: any) => r.client_key);
          }
          if (deletable.length)
            await db(`announcements?company_id=eq.${cid}&client_key=in.(${inList(deletable)})`,
              { method: "DELETE" });
        }
        if (newAnn.length) {
          const company = (await q("companies", `id=eq.${cid}&select=telegram_group_chat_id`))[0];
          for (const a of newAnn)
            await notify(company?.telegram_group_chat_id, `📣 Pengumuman Virtual Office:\n${a.body}`);
        }
        await log(cid, me.id, "state_synced");
        return json({ ok: true });
      }

      case "notify_task": {
        const me = await requireActive(payload.company_id, tid);
        const company = (await q("companies",
          `id=eq.${payload.company_id}&select=telegram_group_chat_id`))[0];
        await notify(company?.telegram_group_chat_id,
          `📌 Tugas baru: ${String(payload.title ?? "").slice(0, 200)}`);
        await log(payload.company_id, me.id, "task_notified");
        return json({ ok: true });
      }

      case "export_backup": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const cid = payload.company_id;
        // company_ai_secrets SENGAJA tidak ikut: API key tidak pernah diekspor.
        const tables = ["companies", "members", "divisions", "employees", "tasks",
          "announcements", "attendance", "activity_log",
          "agent_schedules", "agent_messages", "music_tracks", "room_decor",
          "operator_sites", "operator_jobs", "company_ai_usage",
          "meeting_group_messages"];
        const backup: Record<string, unknown> = {
          exported_at: new Date().toISOString(), company_id: cid,
        };
        for (const t of tables)
          backup[t] = t === "companies"
            ? await q(t, `id=eq.${cid}&select=*`)
            : await q(t, `company_id=eq.${cid}&select=*`);
        // Hash undangan + secret worker tidak ikut cadangan.
        await log(cid, me.id, "backup_exported");
        return json({ ok: true, backup });
      }

      /* ----- Tahap 3: pengaturan AI (HO/admin saja, key tak pernah kembali) ----- */
      case "get_ai_settings": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const row = await aiSecretRow(payload.company_id);
        const company = (await q("companies",
          `id=eq.${payload.company_id}&select=ai_daily_limit,timezone`))[0];
        return json({ ok: true, ai: aiStatus(row),
          ai_daily_limit: company?.ai_daily_limit ?? 100,
          base_url: row?.provider === "custom" ? row.base_url : "" });
      }

      case "save_ai_settings": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const { provider, baseUrl } = resolveProvider(
          String(payload.provider ?? ""), String(payload.base_url ?? ""));
        const model = String(payload.model ?? "").trim();
        if (!model || model.length > 160) throw new Error("MODEL_REQUIRED");
        const existing = await aiSecretRow(payload.company_id);
        const apiKey = String(payload.api_key ?? "").trim();
        if (!apiKey && !existing) throw new Error("API_KEY_REQUIRED");
        // B6: ganti provider/base_url wajib memasukkan ulang kunci, agar
        // kunci lama tidak diam-diam terkirim ke tujuan baru.
        if (!apiKey && existing &&
            (existing.provider !== provider || existing.base_url !== baseUrl))
          throw new Error("API_KEY_REQUIRED");
        const [row] = await db("company_ai_secrets?on_conflict=company_id", {
          method: "POST",
          headers: { prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify({
            company_id: payload.company_id, provider, base_url: baseUrl, model,
            // Key kosong saat edit = key lama dipertahankan, tidak ditampilkan.
            api_key_ciphertext: apiKey
              ? await encryptAiKey(apiKey) : existing.api_key_ciphertext,
            updated_by: me.id,
          }),
        });
        await log(payload.company_id, me.id, "ai_settings_saved");
        return json({ ok: true, ai: aiStatus(row) });
      }

      case "test_ai_settings": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const existing = await aiSecretRow(payload.company_id);
        const { baseUrl } = resolveProvider(
          String(payload.provider ?? existing?.provider ?? ""),
          String(payload.base_url ?? existing?.base_url ?? ""));
        const model = String(payload.model ?? existing?.model ?? "").trim();
        const suppliedKey = String(payload.api_key ?? "").trim();
        // B6: kunci tersimpan hanya boleh diuji ke tujuan yang sama persis.
        if (!suppliedKey && existing && existing.base_url !== baseUrl)
          throw new Error("API_KEY_REQUIRED");
        const apiKey = suppliedKey ||
          (existing ? await decryptAiKey(existing.api_key_ciphertext) : "");
        if (!model || !apiKey) throw new Error("AI_NOT_CONFIGURED");
        const reply = await callAiWith({ baseUrl, model, apiKey },
          [{ role: "user", content: "Balas singkat: OK" }]);
        return json({ ok: true, model, reply: reply.slice(0, 120) });
      }

      case "delete_ai_settings": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        await db(`company_ai_secrets?company_id=eq.${payload.company_id}`,
          { method: "DELETE" });
        await log(payload.company_id, me.id, "ai_settings_deleted");
        return json({ ok: true, ai: aiStatus(null) });
      }

      // Batas jawaban AI harian fleksibel: HO/admin perusahaan mengatur
      // sendiri (angka bebas; 0 = tanpa batas). Terpisah dari API key,
      // jadi bisa diubah tanpa menyentuh provider/model/key.
      case "save_ai_daily_limit": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const limit = Number(payload.ai_daily_limit);
        if (!Number.isInteger(limit) || limit < 0 || limit > 1000000)
          throw new Error("AI_DAILY_LIMIT_INVALID");
        const company = (await q("companies",
          `id=eq.${payload.company_id}&select=timezone`))[0];
        await db(`companies?id=eq.${payload.company_id}`, { method: "PATCH",
          body: JSON.stringify({ ai_daily_limit: limit }) });
        // Bila batas baru masih di atas pemakaian hari ini, bersihkan
        // tanda notifikasi agar pencapaian berikutnya memberi tahu lagi.
        let workDate: string;
        try {
          workDate = new Intl.DateTimeFormat("en-CA", {
            timeZone: company?.timezone || "Asia/Jakarta",
            year: "numeric", month: "2-digit", day: "2-digit",
          }).format(new Date());
        } catch {
          workDate = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Jakarta",
            year: "numeric", month: "2-digit", day: "2-digit",
          }).format(new Date());
        }
        const usageRows = await q("company_ai_usage",
          `company_id=eq.${payload.company_id}&usage_date=eq.${workDate}&limit=1&select=reply_count`)
          .catch(() => []);
        const usedToday = usageRows[0]?.reply_count ?? 0;
        if (limit === 0 || usedToday < limit)
          await db(`company_ai_usage?company_id=eq.${payload.company_id}` +
              `&usage_date=eq.${workDate}`, { method: "PATCH",
            body: JSON.stringify({ limit_notified_at: null }) }).catch(() => {});
        await log(payload.company_id, me.id, "ai_daily_limit_saved");
        return json({ ok: true, ai_daily_limit: limit,
          used_today: usedToday, usage_date: workDate });
      }

      case "save_drive_link": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const url = validateDriveUrl(String(payload.google_drive_url ?? ""));
        await db(`companies?id=eq.${payload.company_id}`, { method: "PATCH",
          body: JSON.stringify({ google_drive_url: url }) });
        await log(payload.company_id, me.id, "drive_link_saved");
        return json({ ok: true, google_drive_url: url });
      }

      case "save_meeting_links": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const links = validateMeetingLinks(payload);
        await db(`companies?id=eq.${payload.company_id}`, { method: "PATCH",
          body: JSON.stringify(links) });
        await log(payload.company_id, me.id, "meeting_links_saved");
        return json({ ok: true, ...links });
      }

      /* ----- Grup chat agent di Ruang Rapat: hanya anggota aktif
         perusahaan ini yang bisa membaca/mengirim; data antarperusahaan
         terpisah lewat company_id di semua query. ----- */
      case "list_meeting_group": {
        await requireActive(payload.company_id, tid);
        const [rows, agents, configured] = await Promise.all([
          q("meeting_group_messages",
            `company_id=eq.${payload.company_id}&order=created_at.desc&limit=100` +
            `&select=id,round_id,sender_kind,sender_name,sender_role,sender_client_key,body,created_at`),
          groupAgents(payload.company_id),
          groupAiConfigured(payload.company_id),
        ]);
        return json({ ok: true,
          messages: [...rows].reverse().map(groupMsgOut),
          agents: agents.map(groupAgentOut),
          ai_configured: configured });
      }

      // Mulai satu putaran: pesan manusia selalu tersimpan (manusia lain
      // di perusahaan boleh ikut membaca/menjawab di putaran berikutnya).
      // Bila belum ada karyawan AI / API key, kembalikan notice jelas
      // agar frontend menampilkan penjelasan, bukan error mentah.
      case "start_meeting_group_round": {
        const me = await requireActive(payload.company_id, tid);
        const body = String(payload.text ?? "").trim().slice(0, 2000);
        if (!body) throw new Error("GROUP_TEXT_REQUIRED");
        const boundEmp = (await q("employees",
          `company_id=eq.${payload.company_id}&member_id=eq.${me.id}&archived_at=is.null&select=client_key,name,role_title`))[0];
        const [agents, configured] = await Promise.all([
          groupAgents(payload.company_id),
          groupAiConfigured(payload.company_id),
        ]);
        const [msg] = await db("meeting_group_messages", {
          method: "POST",
          body: JSON.stringify({
            company_id: payload.company_id, round_id: crypto.randomUUID(),
            sender_kind: "human", member_id: me.id,
            sender_name: (boundEmp?.name || me.display_name ||
              me.telegram_username || "Karyawan").slice(0, 80),
            sender_role: String(boundEmp?.role_title ?? "").slice(0, 80),
            sender_client_key: boundEmp?.client_key ?? "",
            body,
          }),
        });
        await log(payload.company_id, me.id, "meeting_group_round_started");
        return json({ ok: true, round_id: msg.round_id,
          message: groupMsgOut(msg),
          agents: agents.map(groupAgentOut),
          ai_configured: configured,
          notice: !agents.length ? "no_agents"
            : !configured ? "no_key" : null });
      }

      // Satu jawaban agent dalam putaran. Hanya pemulai putaran yang bisa
      // meminta jawaban (tombol berhenti = frontend berhenti meminta),
      // dan tiap agent paling banyak sekali per putaran supaya kuota
      // gratis tidak habis sekali jalan. Jawaban lewat callCompanyAi:
      // batas jawaban AI harian perusahaan terhitung per jawaban agent.
      case "meeting_group_agent_reply": {
        const me = await requireActive(payload.company_id, tid);
        const roundId = String(payload.round_id ?? "");
        if (!/^[0-9a-f-]{36}$/i.test(roundId))
          throw new Error("GROUP_ROUND_INVALID");
        const roundMsgs = await q("meeting_group_messages",
          `company_id=eq.${payload.company_id}&round_id=eq.${roundId}` +
          `&order=created_at.asc&select=*`);
        const starter = roundMsgs.find((m: any) => m.sender_kind === "human");
        if (!starter) throw new Error("GROUP_ROUND_NOT_FOUND");
        if (starter.member_id !== me.id)
          throw new Error("GROUP_ROUND_NOT_YOURS");
        const agent = await findAgent(payload.company_id,
          String(payload.agent_id ?? ""));
        if (roundMsgs.some((m: any) => m.sender_kind === "agent" &&
            m.sender_client_key === agent.client_key))
          throw new Error("GROUP_AGENT_ALREADY_REPLIED");
        // Konteks: riwayat grup terakhir (termasuk jawaban agent lain di
        // putaran ini) sebagai transkrip, agar agent bisa menanggapi
        // pesan manusia dan pendapat rekan agent sebelumnya.
        const history = await q("meeting_group_messages",
          `company_id=eq.${payload.company_id}&order=created_at.desc&limit=20` +
          `&select=sender_kind,sender_name,sender_role,body`);
        const transcript = [...history].reverse().map((m: any) =>
          `${m.sender_name}${m.sender_role ? ` (${m.sender_role})` : ""}` +
          `${m.sender_kind === "agent" ? " [agent AI]" : ""}: ` +
          String(m.body).slice(0, 1000)).join("\n");
        const colleagues = (await groupAgents(payload.company_id))
          .filter((a: any) => a.client_key !== agent.client_key)
          .map((a: any) => `${a.name} (${a.role_title || "Karyawan AI"})`)
          .join(", ");
        const { reply, usage } = await callCompanyAi(payload.company_id, [
          { role: "system", content:
            `${agentSystem(agent)}\n\n` +
            `Kamu ${agent.name} (${agent.role_title || "Karyawan AI"}) sedang ` +
            `rapat dalam grup chat Ruang Rapat Virtual Office bersama ` +
            `karyawan manusia dan agent AI lain${colleagues ? `: ${colleagues}` : ""}. ` +
            `Jawab pesan/tugas terakhir dari manusia dari sudut peranmu. ` +
            `Bila rekan agent sudah menjawab di putaran ini, tanggapi ` +
            `pendapat mereka (setuju, lengkapi, atau sanggah dengan alasan) ` +
            `dan sebut nama mereka; jangan mengulang isi yang sama. ` +
            `Singkat dan jelas dalam Bahasa Indonesia, maksimal sekitar ` +
            `120 kata. Jangan mengarang data perusahaan yang tidak ada di ` +
            `transkrip; bila data kurang, katakan apa yang kurang.` },
          { role: "user", content:
            `Transkrip grup chat terakhir:\n${transcript}\n\n` +
            `Giliranmu menjawab sebagai ${agent.name}.` },
        ]);
        const [msg] = await db("meeting_group_messages", {
          method: "POST",
          body: JSON.stringify({
            company_id: payload.company_id, round_id: roundId,
            sender_kind: "agent", member_id: null,
            sender_name: String(agent.name).slice(0, 80),
            sender_role: String(agent.role_title ?? "").slice(0, 80),
            sender_client_key: agent.client_key,
            body: reply.slice(0, 4000),
          }),
        });
        return json({ ok: true, message: groupMsgOut(msg),
          ai_usage: { daily_limit: usage.limit, used_today: usage.used,
            usage_date: usage.usage_date } });
      }

      /* ----- Karyawan AI (total manusia+AI maks 12, fleksibel;
         ditegakkan juga trigger SQL). API key perusahaan yang sama. ----- */
      case "save_agent": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const cid = payload.company_id;
        const clientKey = validClientKey(payload.agent_id || `agent-${crypto.randomUUID().slice(0, 8)}`);
        const existing = (await q("employees",
          `company_id=eq.${cid}&client_key=eq.${encodeURIComponent(clientKey)}&select=client_key,is_agent,agent_kind,archived_at,member_id`))[0];
        // Manusia lama (apalagi yang sudah terhubung akunnya) tidak boleh
        // diubah menjadi AI lewat jalur ini; data lama dipertahankan.
        if (existing && !existing.is_agent) throw new Error("EMPLOYEE_TYPE_LOCKED");
        const active = await q("employees",
          `company_id=eq.${cid}&archived_at=is.null&select=client_key`);
        const isNewActive = !existing || existing.archived_at;
        if (isNewActive && active.length >= 12)
          throw new Error("FREE_LIMIT_EMPLOYEES");
        const kind = existing
          ? (existing.agent_kind === "operator" ? "operator" : "assistant")
          : (payload.agent_kind === "operator" ? "operator" : "assistant");
        // Divisi pilihan HO/admin; operator tetap di Ruang Operator Web,
        // asisten boleh di divisi kerja mana pun (bukan Ruang Rapat/Operator).
        let wantDiv = kind === "operator" ? "operator"
          : validClientKeyOrEmpty(payload.division_client_key) || "ai";
        if (kind !== "operator" && ["meeting", "operator"].includes(wantDiv))
          wantDiv = "ai";
        const divs = await q("divisions",
          `company_id=eq.${cid}&select=id,client_key`);
        const divRow = divs.find((d: any) => d.client_key === wantDiv) ??
          divs.find((d: any) => d.client_key === (kind === "operator" ? "operator" : "ai"));
        const [agent] = await db("employees?on_conflict=company_id,client_key", {
          method: "POST",
          headers: { prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify({
            company_id: cid, client_key: clientKey,
            division_id: divRow?.id ?? null,
            name: String(payload.name ?? "Asisten AI").slice(0, 80),
            role_title: String(payload.role ?? "Asisten AI").slice(0, 80),
            avatar_theme: ["manusia", "anak", "pet", "monster"].includes(payload.theme)
              ? payload.theme : "monster",
            gender: payload.gender === "perempuan" ? "perempuan" : "laki",
            avatar_color: payload.color ?? "#0ea5e9",
            presence_status: ["online", "sibuk", "istirahat", "offline"]
              .includes(payload.status) ? payload.status : "online",
            current_task: String(payload.task ?? "Siap membantu").slice(0, 200),
            whatsapp: "", telegram_username: "", email: "",
            accessory: ["none","topi","kacamata","headphone","mahkota","pita","bintang"]
              .includes(payload.accessory) ? payload.accessory : "none",
            agent_instructions: String(payload.instructions ?? "").slice(0, 2000),
            is_agent: true, agent_kind: kind, archived_at: null,
          }),
        });
        await log(cid, me.id, "agent_saved");
        return json({ ok: true, agent_id: agent.client_key });
      }

      case "delete_agent": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        await db(`employees?company_id=eq.${payload.company_id}` +
            `&client_key=eq.${encodeURIComponent(payload.agent_id)}&is_agent=eq.true`,
          { method: "PATCH", body: JSON.stringify({ archived_at: new Date().toISOString() }) });
        await db(`agent_schedules?company_id=eq.${payload.company_id}` +
            `&agent_client_key=eq.${encodeURIComponent(payload.agent_id)}`,
          { method: "PATCH", body: JSON.stringify({ enabled: false }) });
        await log(payload.company_id, me.id, "agent_deleted");
        return json({ ok: true });
      }

      case "chat_agent": {
        const me = await requireActive(payload.company_id, tid);
        const agent = await findAgent(payload.company_id, String(payload.agent_id ?? ""));
        const message = String(payload.message ?? "").trim().slice(0, 4000);
        if (!message) throw new Error("MESSAGE_REQUIRED");
        const history = await q("agent_messages",
          `company_id=eq.${payload.company_id}&agent_client_key=eq.${encodeURIComponent(agent.client_key)}` +
          `&member_id=eq.${me.id}&order=created_at.desc&limit=10&select=role,body`);
        const { reply, usage } = await callCompanyAi(payload.company_id, [
          { role: "system", content: agentSystem(agent) },
          ...history.reverse().map((m: any) => ({ role: m.role, content: m.body })),
          { role: "user", content: message },
        ]);
        await db("agent_messages", { method: "POST", body: JSON.stringify([
          { company_id: payload.company_id, agent_client_key: agent.client_key,
            member_id: me.id, role: "user", body: message },
          { company_id: payload.company_id, agent_client_key: agent.client_key,
            member_id: me.id, role: "assistant", body: reply.slice(0, 8000) },
        ]) });
        return json({ ok: true, agent_id: agent.client_key, reply,
          ai_usage: { daily_limit: usage.limit, used_today: usage.used,
            usage_date: usage.usage_date } });
      }

      case "run_agent_task": {
        const me = await requireActive(payload.company_id, tid);
        const company = (await q("companies",
          `id=eq.${payload.company_id}&select=*`))[0];
        let task: any;
        if (payload.task_client_key) {
          task = (await q("tasks",
            `company_id=eq.${payload.company_id}&client_key=eq.${encodeURIComponent(payload.task_client_key)}&select=*`))[0];
          if (!task) throw new Error("TASK_NOT_FOUND");
        } else {
          const title = String(payload.title ?? "").trim().slice(0, 200);
          if (!title) throw new Error("TITLE_REQUIRED");
          const divs = await q("divisions",
            `company_id=eq.${payload.company_id}&client_key=eq.ai&select=id`);
          [task] = await db("tasks", { method: "POST", body: JSON.stringify({
            company_id: payload.company_id,
            client_key: validClientKey(payload.client_key || `task-${crypto.randomUUID().slice(0, 8)}`),
            division_id: divs[0]?.id ?? null, title,
            assignee_client_key: String(payload.agent_id ?? ""),
            status: "todo", created_by: me.id,
          }) });
        }
        const agentKey = String(payload.agent_id || task.assignee_client_key || "");
        const agent = await findAgent(payload.company_id, agentKey);
        await db(`tasks?id=eq.${task.id}`, { method: "PATCH", body: JSON.stringify({
          assignee_name: agent.name, assignee_client_key: agent.client_key }) });
        const done = await runAgentTask(company, task, agent, me);
        return json({ ok: true, task: { id: done.client_key, title: done.title,
          status: done.status, result: done.result, assignee: agent.name,
          assigneeId: agent.client_key } });
      }

      /* ----- Tahap 3: jadwal agent (HO/admin saja) ----- */
      case "save_agent_schedule": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const company = (await q("companies",
          `id=eq.${payload.company_id}&select=timezone`))[0];
        const agent = await findAgent(payload.company_id, String(payload.agent_id ?? ""));
        const frequency = payload.frequency === "interval" ? "interval" : "daily";
        const row: any = {
          company_id: payload.company_id, agent_client_key: agent.client_key,
          title: String(payload.title ?? "Tugas terjadwal").slice(0, 200),
          prompt: String(payload.prompt ?? "").trim().slice(0, 4000),
          frequency,
          interval_hours: frequency === "interval"
            ? Math.min(168, Math.max(1, Number(payload.interval_hours) || 24)) : null,
          daily_time: frequency === "daily"
            ? (/^\d{2}:\d{2}$/.test(payload.daily_time) ? payload.daily_time : "09:00") : null,
          enabled: payload.enabled !== false, created_by: me.id,
        };
        if (!row.prompt) throw new Error("PROMPT_REQUIRED");
        row.next_run_at = nextRunAt(row, Date.now(), company?.timezone || "Asia/Jakarta");
        const [saved] = payload.schedule_id
          ? await db(`agent_schedules?id=eq.${payload.schedule_id}&company_id=eq.${payload.company_id}`,
              { method: "PATCH", body: JSON.stringify(row) })
          : await db("agent_schedules", { method: "POST", body: JSON.stringify(row) });
        await log(payload.company_id, me.id, "agent_schedule_saved");
        return json({ ok: true, schedule: saved });
      }

      case "delete_agent_schedule": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        await db(`agent_schedules?id=eq.${payload.schedule_id}&company_id=eq.${payload.company_id}`,
          { method: "DELETE" });
        return json({ ok: true });
      }

      // Jalankan jadwal jatuh tempo manual (admin) — cadangan bila pg_cron
      // belum terpasang. Pemicu server memakai header x-vo-cron-secret.
      case "run_due_schedules": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        return json({ ok: true, results: await runDueSchedules() });
      }

      /* ----- Tahap 4: musik MP3 (atur: HO/admin; dengar: anggota) ----- */
      case "music_upload_url": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const title = String(payload.title ?? "").trim().slice(0, 120);
        const size = Number(payload.size_bytes ?? 0);
        if (!title || !/\.mp3$/i.test(String(payload.file_name ?? "")))
          throw new Error("MUSIC_NOT_MP3");
        if (!size || size > MUSIC_MAX) throw new Error("MUSIC_TOO_LARGE");
        const path = `${payload.company_id}/${crypto.randomUUID()}.mp3`;
        const res = await fetch(
          `${SUPABASE_URL}/storage/v1/object/upload/sign/${MUSIC_BUCKET}/${path}`,
          { method: "POST", headers: { apikey: SERVICE_KEY,
              authorization: `Bearer ${SERVICE_KEY}`,
              "content-type": "application/json" }, body: "{}" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.url) throw new Error("MUSIC_UPLOAD_URL_FAILED");
        return json({ ok: true, storage_path: path,
          upload_url: `${SUPABASE_URL}/storage/v1${data.url}` });
      }

      case "music_register": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const path = String(payload.storage_path ?? "");
        if (!path.startsWith(`${payload.company_id}/`) || !path.endsWith(".mp3"))
          throw new Error("MUSIC_PATH_INVALID");
        const size = Number(payload.size_bytes ?? 0);
        if (!size || size > MUSIC_MAX) throw new Error("MUSIC_TOO_LARGE");
        const head = await fetch(
          `${SUPABASE_URL}/storage/v1/object/${MUSIC_BUCKET}/${path}`,
          { method: "HEAD", headers: { apikey: SERVICE_KEY,
              authorization: `Bearer ${SERVICE_KEY}` } });
        if (!head.ok) throw new Error("MUSIC_NOT_UPLOADED");
        const [track] = await db("music_tracks", { method: "POST",
          body: JSON.stringify({ company_id: payload.company_id,
            title: String(payload.title ?? "Lagu").slice(0, 120),
            storage_path: path, size_bytes: size, created_by: me.id }) });
        await log(payload.company_id, me.id, "music_added");
        return json({ ok: true, track: { id: track.id, title: track.title,
          size_bytes: track.size_bytes, url: await storageSignedUrl(path) } });
      }

      case "music_delete": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const track = (await q("music_tracks",
          `id=eq.${payload.track_id}&company_id=eq.${payload.company_id}&select=*`))[0];
        if (!track) throw new Error("MUSIC_NOT_FOUND");
        await fetch(`${SUPABASE_URL}/storage/v1/object/${MUSIC_BUCKET}/${track.storage_path}`,
          { method: "DELETE", headers: { apikey: SERVICE_KEY,
              authorization: `Bearer ${SERVICE_KEY}` } }).catch(() => {});
        await db(`music_tracks?id=eq.${track.id}`, { method: "DELETE" });
        await log(payload.company_id, me.id, "music_deleted");
        return json({ ok: true });
      }

      /* ----- Tahap 4: dekorasi (HO/admin) ----- */
      case "save_decor": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const decor = normalizeDecor(payload.decor ?? {});
        const rows = Object.entries(decor).map(([room, cfg]: any) => ({
          company_id: payload.company_id, room_client_key: room,
          preset: cfg.preset, wall_color: cfg.wall, accent_color: cfg.accent,
          updated_by: me.id, updated_at: new Date().toISOString(),
        }));
        if (rows.length)
          await db("room_decor?on_conflict=company_id,room_client_key", {
            method: "POST",
            headers: { prefer: "resolution=merge-duplicates,return=representation" },
            body: JSON.stringify(rows),
          });
        await log(payload.company_id, me.id, "decor_saved");
        return json({ ok: true, decor });
      }

      /* ----- Tahap 4: Operator Web ----- */
      case "save_operator_site": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const site = validateOperatorSite(payload);
        const [saved] = payload.site_id
          ? await db(`operator_sites?id=eq.${payload.site_id}&company_id=eq.${payload.company_id}`,
              { method: "PATCH", body: JSON.stringify(site) })
          : await db("operator_sites", { method: "POST",
              body: JSON.stringify({ company_id: payload.company_id,
                ...site, approved_by: me.id }) });
        await log(payload.company_id, me.id, "operator_site_saved");
        return json({ ok: true, site: saved });
      }

      case "delete_operator_site": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        await db(`operator_sites?id=eq.${payload.site_id}&company_id=eq.${payload.company_id}`,
          { method: "DELETE" });
        await log(payload.company_id, me.id, "operator_site_deleted");
        return json({ ok: true });
      }

      case "rotate_worker_secret": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const secret = crypto.randomUUID().replace(/-/g, "") +
          crypto.randomUUID().replace(/-/g, "");
        await db("company_worker_secrets?on_conflict=company_id", {
          method: "POST",
          headers: { prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify({ company_id: payload.company_id,
            secret_hash: await sha256Hex(secret), updated_by: me.id,
            updated_at: new Date().toISOString() }),
        });
        await log(payload.company_id, me.id, "worker_secret_rotated");
        // Nilai mentah hanya dikembalikan sekali ini ke HO/admin.
        return json({ ok: true, worker_secret: secret });
      }

      case "create_operator_task": {
        const me = await requireActive(payload.company_id, tid);
        const cid = payload.company_id;
        const instruction = String(payload.instruction ?? "").trim().slice(0, 2000);
        if (!instruction) throw new Error("INSTRUCTION_REQUIRED");
        const site = payload.site_id
          ? (await q("operator_sites",
              `id=eq.${payload.site_id}&company_id=eq.${cid}&select=*`))[0]
          : null;
        if (payload.site_id && !site) throw new Error("SITE_NOT_APPROVED");
        const agent = payload.agent_id
          ? await findAgent(cid, String(payload.agent_id)) : null;
        if (agent && agent.agent_kind !== "operator")
          throw new Error("AGENT_NOT_OPERATOR");
        const divs = await q("divisions",
          `company_id=eq.${cid}&client_key=eq.operator&select=id`);
        const [task] = await db("tasks", { method: "POST", body: JSON.stringify({
          company_id: cid,
          client_key: validClientKey(payload.client_key || `op-${crypto.randomUUID().slice(0, 8)}`),
          division_id: divs[0]?.id ?? null, title: instruction.slice(0, 200),
          assignee_name: agent?.name ?? "Operator Web",
          assignee_client_key: agent?.client_key ?? "",
          status: "todo", kind: "operator", operator_status: "queued",
          operator_site_id: site?.id ?? null, created_by: me.id,
        }) });
        const [job] = await db("operator_jobs", { method: "POST",
          body: JSON.stringify({ company_id: cid, task_id: task.id,
            site_id: site?.id ?? null,
            agent_client_key: agent?.client_key ?? "",
            instruction, status: "queued" }) });
        await log(cid, me.id, "operator_task_queued");
        const seen = (await q("company_worker_status",
          `company_id=eq.${cid}&select=last_seen_at`))[0]?.last_seen_at;
        return json({ ok: true, job_id: job.id, task_id: task.client_key,
          operator_status: "queued",
          worker_connected: !!seen && Date.now() - Date.parse(seen) < 120000 });
      }

      default:
        return json({ error: "UNKNOWN_ACTION" }, 400);
    }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    const status = msg.startsWith("INITDATA") ? 401
      : msg === "ADMIN_ONLY" || msg === "NOT_ACTIVE_MEMBER" ||
        msg === "WORKER_SECRET_INVALID" ? 403
      : msg.includes("FREE_LIMIT") || msg.includes("INVITE_") ||
        msg.includes("ATTENDANCE_") || msg === "AI_NOT_CONFIGURED" ||
        msg === "GROUP_AGENT_ALREADY_REPLIED" ? 409
      : msg === "GROUP_ROUND_NOT_YOURS" ? 403
      : /^(PROVIDER|BASE_URL|CLIENT_KEY|DRIVE_URL|MEETING|MODEL|API_KEY|MESSAGE|TITLE|PROMPT|MUSIC|SITE|INSTRUCTION|JOB|AGENT|GROUP)_/.test(msg) ? 400
      : msg.startsWith("AI_PROVIDER_") ? 502 : 500;
    return json({ error: msg }, status);
  }
});
