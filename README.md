# Virtual Office — Tahap 4 (Sunda/Jawa, Musik, Dekorasi, Operator Web)

Status: Tahap 2 dan 3 sudah live (bot @virtual_office_id_bot, project Supabase
`virtual-office`, GitHub Pages). **Kode Tahap 4 di repo ini belum dideploy**:
migrasi SQL baru dan Edge Function versi baru harus dipasang dulu (langkah di
bawah) sebelum Ruang Asisten AI berfungsi di server. Tanpa server, frontend
tetap demo lokal (chat/tugas agent memakai respons mock).

## Arsitektur

- Frontend: GitHub Pages (`index.html`), dibuka sebagai Telegram Mini App.
- Database: Supabase Postgres, banyak perusahaan terpisah per `company_id`,
  tiap perusahaan punya `slug` sendiri (link `?company=<slug>`).
- API: Edge Function `virtual-office-api` — satu-satunya jalur data.
  Memvalidasi Telegram `initData` (HMAC dengan bot token), lalu memakai
  service role. Tabel tidak bisa dibaca langsung oleh anon (RLS aktif,
  tanpa policy anon); mutasi hanya lewat Edge Function.
- Identitas: `telegram_id` tetap (bukan username). Username hanya tampilan/kontak.
- Undangan: kode acak, database hanya menyimpan hash SHA-256, berlaku 24 jam,
  sekali pakai. Anggota yang sudah `active` masuk tanpa undangan ulang.
  Karyawan baru berstatus `pending` sampai disetujui HO/admin.
  Karyawan keluar diarsipkan dan hanya bisa masuk lagi lewat undangan baru.
- Absensi kepercayaan: tombol Masuk/Pulang mencatat jam penekanan
  (`clock_in_at`/`clock_out_at`), tanggal menurut zona waktu perusahaan.
- Batas gratis ditegakkan trigger SQL: total maks 12 karyawan aktif per
  perusahaan, campuran manusia/AI bebas (lihat bagian Karyawan Manusia/AI).
- Notifikasi Telegram: permintaan bergabung (ke HO/admin), persetujuan
  (ke karyawan), pengumuman baru (ke grup perusahaan bila
  `telegram_group_chat_id` diisi), tugas baru (action `notify_task`).
- Cadangan: action `export_backup` khusus HO/admin mengunduh JSON seluruh
  data perusahaan (tanpa hash undangan). Belum ada cadangan terjadwal otomatis.

## File

- `index.html` — frontend; isi `VO_CONFIG` setelah provisioning (lihat bawah).
- `supabase/migrations/20261210000000_virtual_office_stage2.sql` — skema,
  RLS, RPC atomik `vo_create_company`, `vo_accept_invite`, `vo_clock`.
- `supabase/functions/virtual-office-api/index.ts` — Edge Function.
- `lib/stage2-logic.mjs` + `tests/stage2.test.mjs` — logika murni + uji lokal
  (undangan kedaluwarsa, akses tanpa invite ulang, absensi, pemisahan
  perusahaan mock, batas gratis): `node tests/stage2.test.mjs`.

## Provisioning yang masih harus dilakukan (belum dikerjakan)

1. **Bot Telegram** lewat @BotFather: `/newbot`, simpan bot token.
   Lalu `/newapp` (atau Menu Button) arahkan ke URL GitHub Pages
   `https://shelby318.github.io/virtual-office/`.
2. **Project Supabase** baru (region terdekat, mis. Singapore). Jalankan
   migrasi SQL di SQL Editor, atau `supabase link` + `supabase db push`.
3. **Edge Function**: `supabase functions deploy virtual-office-api --no-verify-jwt`
   (`--no-verify-jwt` karena autentikasi memakai initData Telegram).
4. **Secret** di Supabase (Edge Functions → Secrets), jangan hardcode:
   - `TELEGRAM_BOT_TOKEN` — token dari BotFather.
   - `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` — otomatis tersedia.
   - Opsional `ALLOWED_ORIGIN=https://shelby318.github.io`.
5. **Config frontend** di `index.html` bagian `VO_CONFIG`:
   ```js
   const VO_CONFIG={
     supabaseFunctionUrl:'https://<project-ref>.supabase.co/functions/v1/virtual-office-api',
     supabaseAnonKey:'<anon-public-key>',
     telegramBotUsername:'<username_bot_tanpa_@>'
   };
   ```
   Anon key aman dipublikasikan (RLS menolak akses tabel langsung).
   Bot token dan service role key TIDAK PERNAH masuk frontend/repo.
6. Upload `index.html` yang sudah diisi config ke GitHub Pages, buka lewat
   bot Telegram, buat perusahaan pertama (pembuat otomatis HO/admin),
   buat undangan dari menu Pengaturan, uji karyawan kedua sampai disetujui.

## Batasan jujur

- Belum teruji terhadap Supabase/Telegram sungguhan; baru uji lokal
  (sintaks JS/TS, logika mock, UI demo HP/desktop tanpa error console).
  SQL belum dijalankan di Postgres sungguhan.
- Chat internal masih lokal per perangkat (belum tersinkron server).
- Sinkronisasi state memakai model "state perusahaan" dari UI Tahap 1:
  divisi/karyawan/perusahaan hanya bisa diubah HO/admin; tugas/pengumuman
  oleh anggota active. Edit bersamaan dari dua perangkat bisa saling menimpa.
- Kalender perusahaan: belum termasuk. (Musik MP3, bahasa Sunda/Jawa, dan
  Ruang Operator Web masuk Tahap 4; Ruang Rapat lihat bagian di bawah.)
- Cadangan terjadwal otomatis belum ada; yang ada ekspor manual admin.


## Tahap 3 — Ruang Asisten AI

- Ruangan 3D terpisah **Ruang Asisten AI** (divisi khusus `ai`, tidak bisa
  ikut terhapus sinkronisasi) berisi agent AI, maks **2 agent** per
  perusahaan (UI + server + trigger SQL). Agent punya nama, jabatan,
  instruksi, tema/jenis kelamin/warna avatar.
- Agent diberi tugas lewat papan tugas yang sama (pilih agent sebagai
  penanggung jawab, atau tombol **Jalankan Agent**). Hasil kerja masuk
  papan tugas (`tasks.result`), status jadi selesai, dan notifikasi
  Telegram dikirim ke grup perusahaan + pemberi tugas.
- Chat dengan agent di tab **Asisten AI**; riwayat tersimpan di
  `agent_messages`, gelembung pesan tampil di atas avatar agent.
- **API key perusahaan** diinput HO/admin di Pengaturan (provider
  Groq/OpenRouter/OpenAI-compatible lain + model + key). Key dikirim ke
  Edge Function, disimpan **terenkripsi AES-GCM** di tabel
  `company_ai_secrets` yang RLS-nya tanpa policy baca dan hak
  anon/authenticated dicabut — frontend/karyawan tidak bisa membacanya.
  Setelah disimpan key tidak ditampilkan lagi; UI hanya menampilkan status
  terpasang + provider + model. Key tidak masuk state frontend,
  localStorage, ekspor JSON, maupun cadangan data. Karyawan biasa ditolak
  server (`ADMIN_ONLY`) untuk simpan/tes/hapus key, mengatur agent,
  jadwal, dan link Drive.
- **Jadwal otomatis agent** diatur HO/admin (harian pada jam zona waktu
  perusahaan, atau tiap N jam) di tabel `agent_schedules`.
- **Batas jawaban AI harian fleksibel** diatur HO/admin perusahaan sendiri
  di Pengaturan → Batas Jawaban AI (awal 100/hari, angka bebas, 0 = tanpa
  batas; migrasi `20261219000000`). Yang dihitung hanya jawaban karyawan
  AI/Asisten AI yang memakai API key perusahaan (chat + tugas agent),
  diperiksa atomik di server menurut zona waktu perusahaan; chat antar
  karyawan manusia dan tes koneksi tidak dihitung. Batas tercapai: AI
  berhenti sampai besok, pengguna melihat pesan jelas, HO/admin diberi
  tahu lewat Telegram sekali per hari.
- **Grup chat agent di Ruang Rapat** (Martin, 16 Des 2026): ruang meeting
  yang sudah ada mendapat pilihan ketiga selain Zoom dan grup
  Telegram/WA — ngobrol dengan beberapa agent dalam satu grup chat,
  tanpa ruang baru. Satu pesan manusia = satu putaran; tiap karyawan AI
  perusahaan menjawab sekali bergantian dengan nama + peran, bisa
  menanggapi rekan agent lain di putaran yang sama, dengan indikator
  siapa sedang berpikir dan tombol berhenti. Satu API key perusahaan
  dipakai bersama lewat `callCompanyAi`, jadi batas jawaban AI harian
  terhitung per jawaban agent. Riwayat tersimpan per perusahaan di
  `meeting_group_messages` (migrasi `20261220000000`), hanya anggota
  aktif yang bisa kirim/baca, manusia lain boleh ikut chat. Belum ada
  karyawan AI / API key: penjelasan jelas tampil, pesan manusia tetap
  tersimpan. Urutan deploy: migrasi `20261220000000` dulu, lalu Edge
  Function, lalu `index.html`.
- **Google Drive**: link folder Drive admin diatur HO/admin di Pengaturan,
  ditampilkan ke anggota di tab Asisten AI. Hanya link
  `drive.google.com`/`docs.google.com` yang diterima; hasil agent tidak
  otomatis terunggah ke Drive (tetap di papan tugas + Telegram).

### Deploy Tahap 3 (belum dikerjakan)

1. Jalankan migrasi baru di Supabase SQL Editor / `supabase db push`:
   `supabase/migrations/20261211000000_virtual_office_stage3.sql`
   (setelah migrasi Tahap 2).
2. Deploy ulang Edge Function:
   `supabase functions deploy virtual-office-api --no-verify-jwt`
3. Secret tambahan (Edge Functions → Secrets):
   - `VO_CRON_SECRET` — string acak panjang untuk pemicu jadwal.
   - `TELEGRAM_BOT_TOKEN` dan secret Supabase bawaan tetap seperti Tahap 2.
   - Enkripsi key AI diturunkan dari service role key server; bila service
     role key dirotasi, admin harus memasukkan ulang API key perusahaan.
4. Pasang pemicu jadwal sekali di SQL Editor (pg_cron + pg_net; aktifkan
   ekstensinya di Database → Extensions bila belum):
   ```sql
   select public.vo_setup_agent_cron(
     'https://<project-ref>.supabase.co/functions/v1/virtual-office-api',
     '<VO_CRON_SECRET yang sama>');
   ```
   Ini membuat job `virtual-office-agent-schedules` tiap 5 menit yang
   memanggil action `run_due_schedules` dengan header `x-vo-cron-secret`;
   URL + secret disimpan di Vault. **Batasan:** bila pg_cron/pg_net tidak
   tersedia di project, jadwal tetap tersimpan tetapi tidak jalan sendiri —
   admin bisa menekan **Jalankan Jadwal Jatuh Tempo** di UI, atau memakai
   cron eksternal yang memanggil action yang sama dengan header tersebut.
   Ketepatan jadwal mengikuti interval pemicu (maks telat ~5 menit) dan
   batas waktu eksekusi Edge Function.
5. Upload `index.html` terbaru ke GitHub Pages, buka lewat bot Telegram
   sebagai HO/admin, pasang API key di Pengaturan, tes koneksi, tambah
   agent, lalu uji chat + tugas agent + satu jadwal.

### Uji lokal Tahap 3

- `node tests/stage3.test.mjs` — provider/custom URL, penolakan karyawan
  biasa, status tanpa key, sanitasi localStorage/ekspor, batas 2 agent,
  jadwal interval/harian + jatuh tempo, tugas agent selesai dengan mock,
  validasi link Drive, dan pemeriksaan statis tabel secret tanpa policy.
- UI HP 412×915 (Chromium headless, Three.js lokal identik karena CDN
  terblokir di VM uji): ruangan AI tampil, tambah 2 agent (ke-3 ditolak),
  chat mock, tugas agent selesai, jadwal tersimpan, 0 error console.
  Screenshot: `qa-stage3-mobile.png`.
- Belum teruji terhadap Supabase/provider AI sungguhan; SQL Tahap 3 belum
  dijalankan di Postgres sungguhan.

## Tahap 4 — Sunda/Jawa, Musik MP3, Dekorasi, Operator Web

Status kode: selesai lokal dan teruji mock; **belum dideploy** (migrasi SQL
baru + Edge Function baru + `index.html` baru harus dipasang, langkah di bawah).

- **Bahasa**: UI utama Indonesia, Inggris, **Sunda**, dan **Jawa**.
  Tombol bahasa berputar ID → EN → SU → JV; pilihan juga ada di Pengaturan.
- **Musik MP3**: tab **Musik & Dekor** berisi pemutar (putar/jeda,
  sebelumnya/berikutnya, lagu berikutnya otomatis). File MP3 diunggah
  manual, maks **10 MB** per lagu, hanya **HO/admin** yang mengunggah/
  menghapus; anggota bisa mendengarkan. Di server file disimpan di bucket
  Supabase Storage privat `virtual-office-music` (path per perusahaan);
  frontend menerima signed URL berumur 1 jam dari Edge Function, bukan
  akses bucket langsung. Di demo lokal file hanya hidup selama sesi
  (object URL), metadata lagu tersimpan lokal.
- **Editor dekorasi**: preset siap pakai per ruangan — Standar, Hangat,
  Minimal, Ceria — plus warna dinding dan warna aksen furnitur. Hanya
  HO/admin yang mengubah; tersimpan di `room_decor` dan ikut sinkronisasi.
- **Ruang Operator Web**: ruangan 3D terpisah dengan agent operator.
  Batas gratis tetap **total maks 2 agent** (Asisten AI + Operator Web).
  Daftar website/akun yang disetujui hanya diatur HO/admin dan hanya
  menyimpan **label akun** — kata sandi tidak pernah diterima/disimpan.
  Tugas operator dibuat dari tab Operator Web atau papan tugas (pilih
  agent operator) dan tampil di papan tugas dengan status
  antre/dikerjakan/selesai/gagal.

### Batasan jujur Operator Web (penting)

- **Browser agent TIDAK berjalan di Supabase.** Edge Function hanya
  mengelola antrean `operator_jobs`. Yang benar-benar membuka website
  adalah **worker browser eksternal** di komputer/server admin sendiri.
- Tanpa worker terhubung, tugas tetap berstatus **antre (queued)** dan UI
  menyatakan itu; tidak ada klaim tugas sedang dikerjakan.
- Worker mengambil tugas dengan secret khusus perusahaan: HO/admin
  membuat/merotasi secret di tab Operator Web (nilai mentah ditampilkan
  **sekali**, database hanya menyimpan hash SHA-256 di
  `company_worker_secrets`). Karyawan tidak bisa melihat/membuat secret.
- Antarmuka worker (POST ke URL Edge Function, header
  `x-vo-worker-secret: <secret>`, tanpa initData Telegram):
  - `{"action":"worker_ping","payload":{"company_id":"<uuid>","worker_name":"pc-admin"}}`
  - `{"action":"worker_claim","payload":{"company_id":"<uuid>","worker_name":"pc-admin"}}`
    → `{job:{id,instruction,agent_client_key,site:{name,url,account_label}}}` atau `job:null`.
    Klaim atomik lewat RPC `vo_claim_operator_job` (skip locked).
  - `{"action":"worker_complete","payload":{"company_id":"<uuid>","job_id":"<uuid>","result":"…"}}`
  - `{"action":"worker_fail","payload":{"company_id":"<uuid>","job_id":"<uuid>","error":"…"}}`
  Hasil/gagal masuk papan tugas + notifikasi Telegram grup perusahaan.
  Worker dianggap terhubung bila heartbeat/claim terakhir < 2 menit.
- Login website tujuan adalah urusan worker/admin di browser eksternal;
  Virtual Office tidak menyimpan kredensial website apa pun.

### Deploy Tahap 4 (belum dikerjakan)

1. Jalankan migrasi baru di Supabase SQL Editor / `supabase db push`:
   `supabase/migrations/20261212000000_virtual_office_stage4.sql`
   (setelah migrasi Tahap 2 dan 3). Ini juga membuat bucket Storage
   privat `virtual-office-music` (10 MB, MP3 saja).
2. Deploy ulang Edge Function:
   `supabase functions deploy virtual-office-api --no-verify-jwt`
   Tidak ada secret environment baru; secret worker dibuat per perusahaan
   dari UI oleh HO/admin.
3. Upload `index.html` terbaru ke GitHub Pages.
4. Uji lewat bot sebagai HO/admin: ganti bahasa SU/JV, unggah MP3 kecil,
   ubah dekorasi satu ruangan, tambah agent operator + website, buat
   tugas operator (harus antre), buat secret worker, lalu dari komputer
   admin panggil `worker_ping`/`worker_claim`/`worker_complete` dan
   pastikan hasil masuk papan tugas. Uji juga sebagai karyawan biasa:
   form musik/dekorasi/website/secret harus tersembunyi/ditolak.

### Uji lokal Tahap 4

- `node tests/stage4.test.mjs` — putaran bahasa, penolakan karyawan biasa,
  validasi MP3 10 MB, normalisasi dekorasi, validasi website https tanpa
  kredensial, antrean operator antre→dikerjakan→selesai/gagal, worker
  terhubung, batas total 2 agent, dan pemeriksaan statis bucket/RLS/secret.
- UI HP 412×915 (Chromium headless, Three.js lokal identik): ganti bahasa
  ID/EN/SU/JV, unggah MP3 mock + kontrol pemutar, dekorasi tersimpan,
  karyawan biasa ditolak, tugas Operator Web antre dan hasil mock worker
  masuk, 0 error console. Screenshot: `qa-stage4-mobile.png`.
- Belum teruji terhadap Supabase Storage/worker sungguhan; SQL Tahap 4
  belum dijalankan di Postgres sungguhan.


## Ruang Rapat + tata letak berhadapan (lokal, belum dideploy)

Status kode: selesai lokal dan teruji (unit + UI headless mobile/desktop);
**belum dideploy** ke Supabase/GitHub Pages saat bagian ini ditulis.

- Tab **📹 Ruang Rapat** tepat setelah tab Karyawan: tombol besar
  **WhatsApp**, **Telegram**, dan **Zoom**. Tombol hanya aktif (bisa
  diketuk, membuka tab baru) bila link valid terisi; bila kosong tampil
  abu-abu dengan tulisan "Belum diatur HO/admin".
- Form link rapat di tab yang sama hanya untuk **HO/admin** di mode
  server; karyawan biasa hanya melihat tombol. Di demo lokal link
  tersimpan di `state.meetingLinks` (localStorage + ekspor/impor JSON).
  Di server link disimpan per perusahaan di kolom
  `companies.meeting_whatsapp_url`, `meeting_telegram_url`, dan
  `meeting_zoom_url`, dikirim ke semua anggota aktif lewat respons
  bootstrap/company, dan hanya bisa diubah lewat action
  `save_meeting_links` (HO/admin). Kosong = link dihapus.
- Validasi link (frontend + Edge Function sama): wajib `https`, tanpa
  kredensial/port khusus, domain dibatasi — WhatsApp:
  `chat.whatsapp.com`/`wa.me`/`api.whatsapp.com`; Telegram:
  `t.me`/`telegram.me`; Zoom: `zoom.us` dan subdomainnya. Domain peniru
  ditolak. Zoom/WhatsApp/Telegram **tidak tertanam** di Virtual Office;
  tombol membuka link eksternal perusahaan.
- Ruangan 3D bawaan **Ruang Rapat** (divisi khusus `meeting`, meja
  konferensi + layar besar, tidak wajib berisi karyawan, tidak bisa
  dihapus). State lama otomatis mendapatkannya lewat `normalizeState`;
  migrasi menambahkannya untuk perusahaan server yang sudah ada, dan
  sinkronisasi divisi tidak pernah menghapusnya (seperti Ruang Asisten
  AI/Operator Web).
- **Tata letak 3D berhadapan**: ruangan/divisi berpasangan di dua sisi
  lorong tengah (indeks genap sisi belakang, ganjil sisi depan diputar
  180°), pintu semua ruangan menghadap lorong, label ruangan berupa
  sprite yang selalu terbaca (tidak terbalik), kamera awal menyesuaikan
  lebar pasangan ruangan + kedalaman denah agar seluruh kantor masuk
  bingkai di HP dan desktop. Avatar berjalan keluar lewat pintu,
  menyusuri lorong tengah, masuk lewat pintu ruangan tujuan saat chat
  mention, dan pulang lewat jalur yang sama — tidak menembus dinding.
  Klik/ketuk avatar tetap memakai kotak ketuk besar + cadangan terdekat.

### Deploy Ruang Rapat (belum dikerjakan)

1. Jalankan migrasi baru di Supabase SQL Editor / `supabase db push`:
   `supabase/migrations/20261214000000_virtual_office_meeting_room.sql`
   (setelah migrasi Tahap 2, 3, 4, dan perbaikan izin service_role).
   Ini menambah 3 kolom link rapat, ruangan `meeting` untuk perusahaan
   lama, dan memperbarui `vo_create_company` agar perusahaan baru
   langsung punya Ruang Rapat + Asisten AI + Operator Web.
2. Deploy ulang Edge Function:
   `supabase functions deploy virtual-office-api --no-verify-jwt`
   Tidak ada secret environment baru.
3. Upload `index.html` terbaru ke GitHub Pages.
4. Uji lewat bot sebagai HO/admin: buka tab 📹 Ruang Rapat, isi link
   WhatsApp/Telegram/Zoom, simpan, pastikan tombol aktif dan membuka
   link yang benar; kosongkan satu link dan pastikan tombolnya nonaktif.
   Uji sebagai karyawan biasa: form link harus tersembunyi, tombol tetap
   terlihat. Pastikan ruangan 3D berhadapan dengan lorong tengah dan
   avatar berjalan lewat pintu/lorong saat chat mention.

### Uji lokal Ruang Rapat

- `node tests/meeting.test.mjs` — domain resmi diterima, domain peniru/
  http/kredensial/port ditolak, kosong = hapus, hanya HO/admin aktif di
  server, dan pemeriksaan statis frontend/backend/migrasi.
- UI headless mobile 412×915 + desktop: tab Ruang Rapat terlihat, form
  demo menyimpan link, tombol Zoom `href` benar, ruangan berhadapan +
  lorong tengah masuk bingkai, klik avatar membuka kartu, 0 error
  console. Screenshot: `qa-meeting-mobile.png`, `qa-meeting-desktop.png`.


## Karyawan fleksibel Manusia/AI (12 Des 2026)

Update dari versi lama (fitur/data lama dipertahankan). Di menu Karyawan,
tambah karyawan ada pilihan **Karyawan Manusia** (jabatan, WA/Telegram/email,
link undangan) atau **Karyawan AI** (peran, divisi, instruksi kerja; API key
perusahaan yang sama; tanpa WA/email/undangan). Avatar AI tinggal di
divisinya dan memakai papan tugas yang sama. Batas total **12 karyawan aktif,
campuran bebas** (dulu 10 manusia + 2 agent), ditegakkan UI + Edge Function +
trigger SQL migrasi `20261218000000_virtual_office_karyawan_manusia_ai.sql`.
Jenis karyawan lama dikunci saat edit agar data lama tidak rusak.
Uji: `node tests/karyawan-manusia-ai.test.mjs`.
