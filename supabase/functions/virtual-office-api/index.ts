// Virtual Office Tahap 2 — Edge Function (Deno, Supabase).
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

// State perusahaan dalam bentuk yang dipakai frontend Tahap 1.
async function companyState(company: any, me: any) {
  const cid = company.id;
  const [divs, emps, tasks, anns, members, attendance] = await Promise.all([
    q("divisions", `company_id=eq.${cid}&order=sort.asc&select=*`),
    q("employees", `company_id=eq.${cid}&archived_at=is.null&order=created_at.asc&select=*`),
    q("tasks", `company_id=eq.${cid}&order=created_at.desc&select=*`),
    q("announcements", `company_id=eq.${cid}&order=created_at.asc&select=*`),
    q("members", `company_id=eq.${cid}&order=created_at.asc&select=id,telegram_id,telegram_username,display_name,role,status`),
    q("attendance", `company_id=eq.${cid}&member_id=eq.${me.id}&order=work_date.desc&limit=1&select=*`),
  ]);
  const divKey = new Map(divs.map((d: any) => [d.id, d.client_key]));
  return {
    company: { id: cid, slug: company.slug, name: company.name, color: company.color,
      timezone: company.timezone, telegram_group_chat_id: company.telegram_group_chat_id },
    me: { member_id: me.id, role: me.role, status: me.status, telegram_id: me.telegram_id },
    members,
    attendance_today: attendance[0] ?? null,
    state: {
      company: company.name, color: company.color,
      divisions: divs.map((d: any) => ({ id: d.client_key, name: d.name, color: d.color })),
      employees: emps.map((e: any) => ({
        id: e.client_key, name: e.name, role: e.role_title,
        div: divKey.get(e.division_id) ?? (divs[0]?.client_key ?? "ho"),
        theme: e.avatar_theme, color: e.avatar_color, status: e.presence_status,
        task: e.current_task, wa: e.whatsapp, tg: e.telegram_username, email: e.email,
        is_agent: e.is_agent,
      })),
      tasks: tasks.map((t: any) => ({
        id: t.client_key, title: t.title,
        div: divKey.get(t.division_id) ?? (divs[0]?.client_key ?? "ho"),
        assignee: t.assignee_name, status: t.status,
      })),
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
    const { user, startParam } = await validateInitData(String(initData ?? ""));
    const tid = user.id;

    switch (action) {
      case "bootstrap": {
        // Undangan dari start_param bot (t.me/<bot>?startapp=invite_<kode>) atau payload.
        const inviteCode = String(payload.invite_code ??
          (startParam.startsWith("invite_") ? startParam.slice(7) : ""));
        if (inviteCode) {
          const codeHash = await sha256Hex(inviteCode);
          const inv = (await q("invites", `code_hash=eq.${codeHash}&select=company_id`))[0];
          if (inv) {
            const existing = await membership(inv.company_id, tid);
            // Anggota active: akses tanpa undangan ulang, undangan tidak terpakai.
            if (!existing || existing.status !== "active") {
              const accepted = await rpc("vo_accept_invite", {
                p_code_hash: codeHash, p_telegram_id: tid,
                p_username: user.username ?? null, p_display_name: displayName(user),
              });
              const admins = await q("members",
                `company_id=eq.${accepted.company_id}&status=eq.active&role=in.(ho,admin)&select=telegram_id`);
              for (const a of admins)
                await notify(a.telegram_id, `👋 ${displayName(user)} meminta bergabung ke Virtual Office. Setujui di menu Pengaturan.`);
            }
          }
        }
        const mine = await q("members",
          `telegram_id=eq.${tid}&select=*,companies(*)`);
        const wanted = payload.company_slug
          ? mine.find((m: any) => m.companies?.slug === payload.company_slug)
          : mine.find((m: any) => m.status === "active") ?? mine[0];
        if (!wanted) return json({ ok: true, needs_company: true, user: { id: tid, username: user.username } });
        if (wanted.status !== "active")
          return json({ ok: true, pending: true, company: { slug: wanted.companies.slug, name: wanted.companies.name } });
        return json({ ok: true, ...(await companyState(wanted.companies, wanted)) });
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
            return json({ ok: true, ...(await companyState(company, me)) });
          } catch (e) {
            if (String(e).includes("companies_slug_key") && i < 5) continue;
            throw e;
          }
        }
      }

      case "create_invite": {
        const me = await requireActive(payload.company_id, tid);
        if (!isAdmin(me)) throw new Error("ADMIN_ONLY");
        const code = crypto.randomUUID().replace(/-/g, "") +
          crypto.randomUUID().replace(/-/g, "").slice(0, 8);
        const [invite] = await db("invites", {
          method: "POST",
          body: JSON.stringify({
            company_id: payload.company_id, code_hash: await sha256Hex(code),
            created_by: me.id,
            expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
          }),
        });
        await log(payload.company_id, me.id, "invite_created");
        // Kode mentah hanya dikembalikan sekali ini; database menyimpan hash-nya.
        return json({ ok: true, invite_code: code, expires_at: invite.expires_at });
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
            company_id: cid, client_key: String(d.id), name: String(d.name).slice(0, 60),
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
          const empRows = (s.employees ?? []).map((e: any) => ({
            company_id: cid, client_key: String(e.id),
            division_id: divId.get(e.div) ?? null,
            name: String(e.name).slice(0, 80), role_title: String(e.role ?? ""),
            avatar_theme: ["manusia", "anak", "pet", "monster"].includes(e.theme) ? e.theme : "manusia",
            avatar_color: e.color ?? "#2563eb",
            presence_status: ["online", "sibuk", "istirahat", "offline"].includes(e.status) ? e.status : "offline",
            current_task: String(e.task ?? ""), whatsapp: String(e.wa ?? ""),
            telegram_username: String(e.tg ?? "").replace(/^@/, ""),
            email: String(e.email ?? ""), is_agent: !!e.is_agent, archived_at: null,
          }));
          if (empRows.length)
            await db("employees?on_conflict=company_id,client_key", {
              method: "POST",
              headers: { prefer: "resolution=merge-duplicates,return=representation" },
              body: JSON.stringify(empRows),
            });
          // Karyawan yang dihapus di UI diarsipkan, bukan dihapus permanen.
          const keep = empRows.map((e: any) => `"${e.client_key}"`).join(",");
          await db(`employees?company_id=eq.${cid}&archived_at=is.null` +
              (keep ? `&client_key=not.in.(${keep})` : ""),
            { method: "PATCH", body: JSON.stringify({ archived_at: new Date().toISOString() }) });
          const keepDiv = divRows.map((d: any) => `"${d.client_key}"`).join(",");
          if (keepDiv)
            await db(`divisions?company_id=eq.${cid}&client_key=not.in.(${keepDiv})`,
              { method: "DELETE" });
        }
        const divs = await q("divisions", `company_id=eq.${cid}&select=id,client_key`);
        const divId = new Map(divs.map((d: any) => [d.client_key, d.id]));
        const taskRows = (s.tasks ?? []).map((t: any) => ({
          company_id: cid, client_key: String(t.id), division_id: divId.get(t.div) ?? null,
          title: String(t.title).slice(0, 200), assignee_name: String(t.assignee ?? ""),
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
          await db(`tasks?company_id=eq.${cid}&client_key=eq.${encodeURIComponent(t.client_key)}`,
            { method: "PATCH", body: JSON.stringify({ status: t.status, title: t.title }) });
        const annRows = (s.announcements ?? []).map((a: any) => ({
          company_id: cid, client_key: String(a.id),
          body: String(a.text).slice(0, 1000), created_by: me.id,
        }));
        let newAnn: any[] = [];
        if (annRows.length)
          newAnn = await db("announcements?on_conflict=company_id,client_key", {
            method: "POST",
            headers: { prefer: "resolution=ignore-duplicates,return=representation" },
            body: JSON.stringify(annRows),
          });
        const keepTask = taskRows.map((x: any) => `"${x.client_key}"`).join(",");
        await db(`tasks?company_id=eq.${cid}` + (keepTask ? `&client_key=not.in.(${keepTask})` : ""),
          { method: "DELETE" });
        const keepAnn = annRows.map((x: any) => `"${x.client_key}"`).join(",");
        await db(`announcements?company_id=eq.${cid}` + (keepAnn ? `&client_key=not.in.(${keepAnn})` : ""),
          { method: "DELETE" });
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
        const tables = ["companies", "members", "divisions", "employees", "tasks",
          "announcements", "attendance", "activity_log"];
        const backup: Record<string, unknown> = {
          exported_at: new Date().toISOString(), company_id: cid,
        };
        for (const t of tables)
          backup[t] = t === "companies"
            ? await q(t, `id=eq.${cid}&select=*`)
            : await q(t, `company_id=eq.${cid}&select=*`);
        // Hash undangan tidak ikut cadangan.
        await log(cid, me.id, "backup_exported");
        return json({ ok: true, backup });
      }

      default:
        return json({ error: "UNKNOWN_ACTION" }, 400);
    }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    const status = msg.startsWith("INITDATA") ? 401
      : msg === "ADMIN_ONLY" || msg === "NOT_ACTIVE_MEMBER" ? 403
      : msg.includes("FREE_LIMIT") || msg.includes("INVITE_") ||
        msg.includes("ATTENDANCE_") ? 409 : 500;
    return json({ error: msg }, status);
  }
});
