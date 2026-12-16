# Virtual Office — Spesifikasi (belum final, jangan dibangun dulu)

Dicatat 10 Des 2026 dari tanya-jawab satu per satu dengan Martin. Martin menegaskan belum selesai dan jangan dibuat dulu.

- Template baru terpisah, bukan mengembangkan Kantor Virtual SIEZTA PETTY.
- Nama: Virtual Office.
- Untuk perusahaan umum; konsep work from home: perusahaan punya kantor virtual, karyawan sungguhan datang/masuk secara online.
- Agent AI dilupakan dulu; fokus karyawan sungguhan.
- Tampilan 3D, avatar beranimasi layaknya orang bekerja; kamera bisa digeser, diperbesar, diputar.
- Fleksibel: satu kantor dengan divisi/ruangan yang bisa ditambah, diubah, dihapus manual sesuai kebutuhan user.
- Isi awal: Head Office 1 orang, Marketing 3 orang, Medsos Team 3 orang; bagian lain ditambah/dikurangi manual. Perusahaan baru diberi contoh fiktif.
- Meeting room: tab **📹 Ruang Rapat** yang mudah ditemukan berisi tombol besar Grup WA / Telegram / Zoom (aktif hanya bila link valid terisi; kosong tampil "Belum diatur HO/admin"), plus ruangan 3D bawaan **Ruang Rapat**. Link diisi manual oleh HO/admin di form tab Ruang Rapat; di mode server tersimpan per perusahaan agar semua anggota melihat link yang sama. Zoom/WhatsApp/Telegram tidak tertanam — tombol membuka link eksternal perusahaan. (Diimplementasikan lokal 11 Des 2026; belum dideploy saat catatan ini ditulis.)
- Tata letak 3D: ruangan/divisi saling berhadapan di dua sisi lorong tengah (tidak berjejer memanjang), pintu menghadap lorong, label ruangan terbaca dari kamera awal, dan avatar berjalan lewat pintu + lorong saat chat mention.
- Tema avatar bisa dipilih dan dikolaborasikan sesuai selera per karyawan: pet, manusia, anak kecil, monster lucu. Warna pakaian dan aksesori bisa diganti.
- Klik avatar: kartu data + tombol hubungi WhatsApp, Telegram, email.
- Data karyawan diisi manual oleh user: nama, jabatan, divisi, status kerja, tugas saat ini, kontak WhatsApp, username Telegram, email.
- Server/pintu masuk di Telegram; karyawan cukup sekali diundang lewat link atau kode perusahaan, selanjutnya bisa akses tanpa undangan ulang; login otomatis dengan ID Telegram yang tetap; username hanya untuk tampilan dan tombol hubungi.
- Karyawan baru harus disetujui Head Office (HO)/admin dulu.
- Status karyawan bisa ditampilkan: online, sibuk, istirahat, offline.
- Papan tugas tiap divisi.
- Absensi masuk dan pulang.
- Papan pengumuman perusahaan; pengumuman otomatis dibagikan ke grup Telegram perusahaan.
- Dokumen/file bersama disimpan di Google Drive admin (link).
- Yang boleh mengubah kantor, divisi, data karyawan hanya Head Office (HO) dan admin.
- Siapa saja bisa memakai; data antarperusahaan tidak dicampur; tiap perusahaan punya link berbeda (multi-perusahaan terpisah).
- Bahasa utama Indonesia; pilihan bahasa Inggris, Sunda, Jawa.
- Warna/tema kantor bisa diganti tiap perusahaan.
- Logo dibuat otomatis dari inisial, perusahaan bisa mengganti logo kapan saja.
- Absensi dan tugas bisa diekspor ke Excel/PDF.
- Notifikasi Telegram untuk tugas baru, pengumuman, persetujuan karyawan baru.
- Cadangan data perusahaan otomatis, bisa diunduh admin.
- Tampilan untuk HP dan komputer, dengan penyesuaian kualitas/mode ringan untuk HP lemah.
- Panduan singkat saat pertama kali masuk.
- Kalender perusahaan untuk jadwal meeting dan tenggat tugas.
- Pemutar musik MP3 di dalam ruangan; musik diunggah manual dan hanya bisa diatur admin.
- Dekorasi dan furnitur ruangan bisa diganti admin.
- Tidak perlu papan tulis/catatan tempel; sudah ada papan pengumuman.
- Dasbor Head Office: ringkasan kehadiran, tugas, dan aktivitas agent.
- Riwayat aktivitas hanya bisa dilihat admin.
- Pencarian hanya untuk tugas dan dokumen; karyawan cukup diklik avatarnya.
- Mode terang dan gelap.
- Chat internal umum di dalam kantor, bisa dibaca semua karyawan; menyebut karyawan tertentu membuat avatar menghampiri avatar karyawan yang diajak bicara. Pesan tampil sebagai gelembung di atas avatar.
- Fitur inti lain yang disetujui: ganti nama/logo/warna perusahaan, panel pengaturan, simpan otomatis, ekspor-impor data template.
- Coba yang gratis dulu; jangan duluan membahas fitur berbayar.
- Jadwal/shift kerja diatur oleh HO/admin.
- Berikutnya membahas fitur agent AI (konsep campuran manusia dan agent AI; agent membantu saat user offline atau bekerja saat disuruh).
- API key ditambahkan oleh admin dan hanya admin yang bisa melihatnya; disimpan di server, tidak tampil di HP karyawan. API key AI tidak otomatis memberi akses medsos/Flow/CapCut/web lain; itu perlu login/izin akun terpisah.
- Tugas agent AI diberikan lewat papan tugas yang sama seperti karyawan manusia. Hasil kerjanya dikirim ke papan tugas, Google Drive, dan grup Telegram. Agent bekerja otomatis terjadwal dan jadwalnya bisa disesuaikan oleh admin saja.
- Dua ruang khusus karyawan agent AI:
  1. Ruang Asisten AI — agent gratis (mis. Groq, OpenRouter): chat, bantu tugas teks, draf email/konten/marketing, ringkasan pengumuman/meeting, terjemahan, analisis laporan.
  2. Ruang Operator Web — agent AI yang bisa membuka berbagai web seperti Siezta (butuh runtime agent + browser di server, bukan hanya API key). Akun web yang dibuka diatur dan disetujui admin saja.
- Fitur agent AI (dibahas 10 Des 2026): API key ditambahkan oleh admin dan hanya admin yang bisa melihat/menggantinya; key harus disimpan di server, tidak boleh tampil di HP karyawan.
- Yang butuh API key: chat dengan agent AI, agent membantu tugas teks, draf email/konten/marketing, ringkasan pengumuman dan hasil meeting, terjemahan, analisis laporan tugas dan absensi. Kantor 3D, absensi, papan tugas, status, meeting room, dan ekspor laporan tidak butuh API key.
- API key AI tidak otomatis memberi akses medsos, Flow, CapCut, atau website lain; layanan itu perlu login/izin akun terpisah dan sebagian tidak punya API resmi. Agent bisa menyiapkan kontennya, posting/edit tetap perlu koneksi akun yang disetujui admin.
- Catatan jujur yang sudah disampaikan: template file/website biasa berhenti saat user offline; agent yang tetap bekerja butuh server hidup 24 jam + API key. Platform final belum diputuskan Martin.

- Head Office (HO) dan admin bisa diisi satu akun yang sama atau dua akun berbeda.
- Pembuat perusahaan pertama otomatis menjadi HO/admin awal.
- Karyawan yang keluar/dikeluarkan datanya diarsipkan dan tidak bisa mengakses kantor kecuali diundang ulang.
- Link undangan berlaku 1x24 jam.
- WhatsApp dan email karyawan bisa dilihat semua karyawan.
- Zona waktu perusahaan diatur HO/admin.
- Absensi cukup menggunakan kepercayaan, tanpa cek lokasi; mencatat jam karyawan menekan tombol masuk/pulang.
- Versi gratis maksimal 10 karyawan dan 2 agent AI per perusahaan. Setiap perusahaan memasang API key AI sendiri.
- Saat mengisi data, karyawan diberi tahu WhatsApp dan emailnya dapat dilihat semua karyawan di perusahaan yang sama.
- Setiap karyawan memilih sendiri satu tema avatar; satu kantor boleh berisi tema berbeda-beda.
- Tahap pembuatan: 1) demo satu perusahaan satu file HTML; 2) server banyak perusahaan + Telegram; 3) agent AI terjadwal, Ruang Asisten AI, Google Drive; 4) bahasa Sunda/Jawa, musik MP3, editor dekorasi, Ruang Operator Web terakhir.

## Revisi 1-9 (Martin, 11 Des 2026 malam)
1. Menu gelembung melayang bersimbol/ikon, bukan tab berjejer, bukan inisial.
2. Isi karyawan tersembunyi di dalam menu gelembung.
3. Dashboard hanya kantor virtual 3D + absensi + simbol menu.
4. Undangan per karyawan: isi data karyawan dulu, tombol generate link di bawahnya; satu link satu karyawan, sekali pakai, 1x24 jam.
5. Klik link undangan (Telegram start_param) langsung masuk otomatis tanpa input kode; akun terikat ke data/avatar karyawan (status, absensi, chat menempel avatar). Masuk berikutnya otomatis. Tanpa undangan hanya tampilan pembuat perusahaan.
6. Chat memakai identitas avatar yang terikat.
7. Ruang meeting 3D bisa diklik, muncul pilihan WhatsApp/Telegram/Zoom.
8. Klik avatar sendiri: edit avatar, edit data, edit dekorasi/aksesoris (aksesoris avatar: topi, kacamata, headphone, mahkota, pita, bintang).
9. Klik avatar karyawan lain: menu chat + minta bantuan tugas, chat bawaan Virtual Office.

## Karyawan fleksibel Manusia/AI (Martin, 12 Des 2026)
- Update Virtual Office yang lama, bukan buat ulang; semua fitur dan data lama dipertahankan.
- Tambah karyawan ada 2 opsi: **Karyawan Manusia** (nama, jabatan, divisi, WA, Telegram, email, generate link undangan per karyawan) atau **Karyawan AI** (nama, peran, divisi, instruksi kerja; memakai API key perusahaan yang sama; tanpa WA/Telegram/email dan tanpa link undangan).
- Karyawan AI tampil sebagai avatar di divisinya sendiri (boleh divisi kerja biasa, tidak harus Ruang Asisten AI) dan memakai papan tugas yang sama; tugas untuk AI masuk divisi tempat AI itu berada. Ruang Asisten AI dan Ruang Operator Web lama tetap ada.
- Batas baru: **total karyawan aktif maks 12, campuran manusia/AI bebas** (mis. 12 manusia, 6+6, atau 12 AI). Angka 12 sama dengan total batas lama (10 manusia + 2 agent) agar perusahaan lama yang sudah penuh tidak melanggar batas. Ditegakkan di UI, Edge Function, dan trigger SQL `vo_free_limit` (migrasi `20261218000000`).
- Jenis karyawan lama dikunci saat edit: manusia yang sudah terhubung akunnya tidak bisa diubah jadi AI dan sebaliknya, agar data lama tidak rusak. Sinkronisasi server juga mempertahankan jenis lama.

## Batas jawaban AI fleksibel (Martin, 14 Des 2026)
- Selama API gratis tidak ada masalah biaya, jadi batas jawaban AI diatur HO/admin perusahaan masing-masing di Pengaturan → Batas Jawaban AI, bukan angka mati sistem. Nilai awal 100 jawaban AI per hari; angka bebas, 0 = tanpa batas, bisa diubah kapan saja tanpa menyentuh API key.
- Yang dihitung hanya jawaban karyawan AI/Asisten AI yang memakai API key perusahaan (chat agent + tugas agent manual/terjadwal). Chat antar karyawan manusia dan tes koneksi API key tidak dihitung; jawaban yang gagal dari provider tidak ikut terhitung.
- Pemeriksaan atomik di server (RPC `vo_claim_ai_reply`, migrasi `20261219000000`), hitungan harian per perusahaan menurut zona waktu perusahaan. Batas tercapai: AI berhenti menjawab sampai besok, pengguna melihat pesan jelas, HO/admin diberi tahu lewat Telegram sekali per hari.

## Grup chat agent di Ruang Rapat (Martin, 16 Des 2026)
- Tidak buat ruang baru: ruang meeting yang sudah ada mendapat pilihan ketiga. Saat masuk Ruang Rapat pilihannya: (1) Zoom meeting, (2) grup Telegram/WA, (3) ngobrol dengan beberapa agent dalam grup chat.
- Pilihan ketiga membuka satu grup chat berisi karyawan AI perusahaan itu. Pengguna kirim pesan/tugas, para agent menjawab bergantian dengan nama dan peran masing-masing, dan bisa saling menanggapi pesan agent lain dalam putaran yang sama. Manusia lain di perusahaan boleh ikut chat dan membaca riwayatnya.
- Satu API key perusahaan yang sudah ada dipakai bersama (jalur `callCompanyAi`); batas jawaban AI harian perusahaan tetap berlaku dan terhitung per jawaban agent.
- Batas putaran: satu pesan manusia = satu putaran, tiap agent menjawab paling banyak sekali per putaran (perusahaan maks 12 karyawan), diminta satu per satu berurutan dengan indikator siapa sedang berpikir dan tombol berhenti. Hanya pemulai putaran yang bisa meminta jawaban agent di putarannya.
- Riwayat grup chat tersimpan per perusahaan (tabel `meeting_group_messages`, migrasi `20261220000000`), data antarperusahaan terpisah, hanya anggota aktif yang bisa kirim/baca.
- Perusahaan belum punya API key atau belum ada karyawan AI: tampil penjelasan jelas (pesan manusia tetap tersimpan), bukan error mentah. Pilihan Zoom dan grup Telegram/WA tetap seperti sebelumnya.
