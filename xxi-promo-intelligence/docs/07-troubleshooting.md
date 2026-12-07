# 07 · Troubleshooting Guide

| Gejala | Kemungkinan penyebab | Tindakan |
|---|---|---|
| Web app menampilkan "Halaman tidak tersedia" | Role tidak punya akses menu | Cek role di User Management; matriks di `03-security-and-roles.md`. |
| Tombol **Login dengan Google** tidak muncul | Deployment `access: ANYONE` / akun beda domain → `Session.getActiveUser()` kosong | Deploy dengan akses domain Workspace; atau pakai email + password. |
| "Sesi berakhir" berulang | Idle > 2 jam / absolut > 12 jam / CacheService di-evict | Login ulang. Wajar; sesi sengaja tidak permanen. |
| Akun terkunci saat login | 5 percobaan gagal | Tunggu 15 menit atau Super Admin melakukan reset password. |
| `RATE_LIMITED` | > 150 request/menit dari satu token | Hindari skrip otomatis ke web app; tunggu 1 menit. |
| Sinkronisasi tidak berjalan | Trigger belum dipasang / duplikat / `SYNC_ENABLED=false` | Settings → Integrasi → **Pasang ulang** trigger; cek `SYNC_ENABLED`. |
| `SKIPPED_LOCKED` di Sync Log | Run sebelumnya masih berjalan | Normal. Mutex dianggap basi setelah 10 menit tanpa heartbeat. |
| Status `CONTINUED` / checkpoint | Run mendekati batas 6 menit Apps Script | Normal; dilanjutkan otomatis oleh trigger continuation. Bila terus terjadi: kurangi `maxItemsPerRun`/`followLimit`, naikkan interval. |
| Sumber `DOWN` / `DEGRADED` | HTTP 4xx/5xx, timeout, respons kosong | Lihat `lastError` (Kelola sumber) & Error Log; jalankan **Uji kelayakan URL**. Data lama tetap dipertahankan. |
| Sumber `BLOCKED_BY_ROBOTS` | robots.txt melarang path | **Jangan** menonaktifkan `respectRobots` tanpa izin tertulis. Gunakan newsletter/manual/kerja sama. |
| Sumber `STALE` | Tidak ada sukses selama `STALE_AFTER_HOURS` | Periksa sumber; promo tetap tampil dengan waktu "Terakhir diverifikasi". |
| Probe: "indikasi SPA" | Konten dirender JavaScript | UrlFetchApp tidak menjalankan JS → pilih feed/API resmi/newsletter/manual. |
| Promo tidak muncul padahal ada di sumber | Filter relevansi (sumber SECONDARY harus menyebut XXI/bioskop), `linkPattern` tidak cocok, item belum berubah (hash sama) | Cek RAW_DATA (`processStatus`), sesuaikan `configJson`, Sync Now. |
| Banyak `NEEDS_VERIFICATION` | Tanggal/benefit tidak tertulis eksplisit di sumber | Lengkapi via Edit promo / Verification Center. Sistem tidak menebak. |
| `DATA_CONFLICT` | Dua sumber menyebut nilai berbeda | Verification Center → pilih nilai yang benar ("Pakai") setelah cek sumber resmi. |
| Promo duplikat | Judul/benefit berbeda signifikan antar sumber | Verification Center → POSSIBLE_DUPLICATE → **Gabungkan**; atau turunkan `DUP_MERGE_THRESHOLD` sedikit. |
| AI tidak dipanggil | `AI_ENABLED=false`, key kosong, limit harian habis, mode `LOW_CONFIDENCE` & confidence rule tinggi | Settings → Tes Gemini; cek `AI_DAILY_LIMIT`. |
| AI error 404 model | Nama `AI_MODEL` tidak tersedia | Ganti ke model yang tersedia di akun Anda. |
| Email tidak terkirim | Kuota MailApp habis / `notifyEmail=false` | Lihat kuota di Settings → Integrasi; NOTIFICATION_LOG.channelStatus. |
| Telegram 400/403 | chat_id salah / bot belum di-start / dikeluarkan dari grup | Kirim `/start`, cek chat_id, Tes Telegram. |
| WhatsApp gagal | Template belum disetujui, versi API, token kedaluwarsa | Periksa di Meta Business Manager; perbarui `WHATSAPP_ACCESS_TOKEN`. |
| Export XLSX gagal | Scope Drive belum disetujui | Jalankan fungsi apa pun di editor untuk memicu consent ulang. |
| Spreadsheet lambat | Data besar (puluhan ribu baris) | Retensi RAW/log aktif (`maintenanceJob`); arsipkan; pertimbangkan migrasi BigQuery (`02-architecture.md`). |
| Integritas: orphan FK | Edit manual di spreadsheet | Settings → Pemeliharaan → Jalankan pemeriksaan; perbaiki baris yang dilaporkan. Hindari edit langsung di sheet. |
| `Terjadi kesalahan internal. Ref: XXXX` | Bug/exception tak terduga | Cari `ref` di ERROR_LOG (kolom context) untuk stack trace. |

## Diagnostik cepat dari editor
```js
checkIntegrity();          // FK & PK
runSyncNow();              // sinkronisasi manual dengan log
TriggerManager.status();   // jumlah trigger per handler
SyncEngine.status();       // mutex, checkpoint, run terakhir
```
