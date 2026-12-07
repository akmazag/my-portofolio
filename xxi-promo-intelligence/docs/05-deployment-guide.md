# 05 · Deployment Guide

## Prasyarat
* Akun Google (disarankan **Google Workspace** — kuota lebih besar & login Google domain).
* Node.js ≥ 18 bila memakai `clasp` (opsional).

## Opsi A — clasp (disarankan)
```bash
npm i -g @google/clasp
clasp login
cd xxi-promo-intelligence
clasp create --type standalone --title "XXI Promo Intelligence System" --rootDir src
#   atau: cp .clasp.json.example .clasp.json  lalu isi scriptId
clasp push          # Config.gs & Utils.gs dimuat lebih dulu (filePushOrder)
clasp open
```

## Opsi B — manual di editor
1. Buat project baru di <https://script.google.com>.
2. Project Settings → centang *Show "appsscript.json"*; salin isi `src/appsscript.json`.
3. Buat file `.gs` dan `.html` dengan nama **persis** sama seperti di `src/` (tanpa ekstensi di editor).
   Urutan tidak berpengaruh karena semua modul memakai lazy reference, tetapi `Config.gs` & `Utils.gs` sebaiknya paling atas.

## Inisialisasi (sekali)
Jalankan dari editor (pilih fungsi → Run), setujui izin OAuth:

| Langkah | Fungsi | Hasil |
|---|---|---|
| 1 | `setupDatabase()` | Membuat spreadsheet **PRODUCTION** dengan 16 sheet + default settings + katalog sumber (disabled) + partner + Super Admin = akun Anda. Lihat **Executions → Logs** untuk URL DB & password sementara. |
| 2 | `setupTriggers()` | Memasang trigger sync (default 15 menit), daily digest 08:00 WIB, maintenance harian. Idempoten (tidak membuat duplikat). |
| 3 | Deploy → *New deployment* → **Web app** | *Execute as:* **Me**; *Who has access:* **Anyone within <domain>** (Workspace) — disarankan. Simpan URL `/exec` ke setting `APP_BASE_URL`. |
| 4 | Login ke web app | Login Google (bila domain) atau email + password sementara → wajib ganti password. |
| 5 | Master data | Import outlet (CSV) di **Master Outlet**; lengkapi partner. |
| 6 | Sumber | **Source Management → Uji kelayakan URL** untuk tiap sumber → isi URL final, `legalBasis`, centang *Diverifikasi Admin* → aktifkan → **Sync Now**. |
| 7 | Integrasi (opsional) | Lihat `06-api-configuration.md`. |

> `appsscript.json` di repo memakai `"access": "ANYONE"` agar bisa dipakai akun non-Workspace dengan login
> email/password. Untuk organisasi Workspace ubah ke `"DOMAIN"` sehingga `Session.getActiveUser()` mengembalikan
> email pengguna dan tombol **Login dengan Google** aktif.

## Script Properties
Diisi otomatis: `DB_SPREADSHEET_ID`, `APP_ENV`, `WEBHOOK_SECRET`, `AUTH_PEPPER`, `CACHE_VERSION`, `SYNC_MUTEX_*`, `AI_USAGE`.
Diisi manual (Project Settings → Script Properties) bila dipakai:

| Key | Untuk |
|---|---|
| `GEMINI_API_KEY` | AI extraction (opsional) |
| `TELEGRAM_BOT_TOKEN` | Notifikasi Telegram |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp Cloud API (opsional) |
| `BACKUP_FOLDER_ID` | Folder Drive tujuan backup (opsional; default dibuat otomatis) |
| `<NAMA_BEBAS>` | Token sumber JSON_API berizin — direferensikan lewat `authPropertyKey` sumber |

**Jangan pernah** menulis token di sheet, HTML, atau `configJson`.

## Environment DEMO / TEST
* `setupDemoEnvironment()` — spreadsheet **terpisah** berisi data `[DEMO]`, aplikasi berpindah ke mode DEMO (pita ungu di UI).
* `switchToProduction()` — kembali ke database produksi. Data demo tidak pernah ditulis ke spreadsheet produksi.
* `runAllTests()` — membuat spreadsheet TEST sendiri, memakai transport HTTP/AI tiruan, tidak memasang trigger.

## Update versi
`clasp push` → Deploy → *Manage deployments* → edit deployment yang sama → *New version* (URL tetap).
Skema baru otomatis ditambahkan oleh `setupDatabase()` (idempoten: menambah sheet/kolom yang belum ada, tidak menghapus data).

## Rollback
*Manage deployments* → pilih versi sebelumnya. Data: restore dari file backup di Drive (`system.backup` / backup mingguan).
