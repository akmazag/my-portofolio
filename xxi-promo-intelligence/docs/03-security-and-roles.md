# 03 · Role Permission Matrix & Security

## 1. Role Permission Matrix

Ditegakkan di backend (`Permission.MATRIX` + `route.perm` di `Code.gs`). Menu frontend hanya
turunan dari matriks yang sama — menyembunyikan menu **bukan** mekanisme keamanan.

| Permission | Super Admin | Admin | Management | Area | Outlet |
|---|:-:|:-:|:-:|:-:|:-:|
| dashboard.view · promo.read · calendar.view | ✓ | ✓ | ✓ | ✓¹ | ✓² |
| report.export (data tetap di-scope) | ✓ | ✓ | ✓ | ✓¹ | ✓² |
| notification.read · profile.manage | ✓ | ✓ | ✓ | ✓ | ✓ |
| analytics.view · sync.view · master.view | ✓ | ✓ | ✓ | – | – |
| promo.write · promo.verify · promo.suspend | ✓ | ✓ | – | – | – |
| sync.run · verification.manage · master.manage · logs.view · source.view | ✓ | ✓ | – | – | – |
| source.manage (termasuk probe URL) | ✓ | – | – | – | – |
| user.manage · audit.view · settings.manage | ✓ | – | – | – | – |

¹ **Area**: promo NASIONAL + REGIONAL yang region-nya cocok dengan area user + promo OUTLET di outlet dalam areanya.
² **Outlet**: promo NASIONAL + promo yang dipetakan ke outlet user (dan regional yang mencakup kota/area outlet tersebut).
Promo dengan cakupan `UNSPECIFIED` (sumber tidak menyebut cakupan) tetap terlihat oleh semua role, tetapi
selalu diberi label **"Cakupan belum terverifikasi"** di UI sehingga pengguna area/outlet tahu bahwa keberlakuannya
perlu dicek ke sumber resmi. Admin dapat melengkapi cakupan lewat Edit promo.

Row-level scoping diterapkan di `PromoService.visible_()` dan dipakai oleh list, detail (404 bila
di luar scope), dashboard, kalender, analytics, laporan dan export.

## 2. Autentikasi

* **Utama: Google Workspace** — `Session.getActiveUser()` (web app *Execute as: User deploying*,
  *Who has access: Anyone within domain*). Email harus terdaftar di `USERS`.
* **Alternatif: email + password** — hash iteratif HMAC-SHA256 (`PASSWORD_ITERATIONS`) + salt per user +
  pepper (`AUTH_PEPPER` di Script Properties). Perbandingan *constant-time*. Kebijakan: ≥ 10 karakter, huruf + angka.
  Password sementara wajib diganti saat login pertama (`MUST_CHANGE_PASSWORD`).
* **Login throttle**: 5 gagal → kunci 15 menit per email.
* **Session**: token acak 256-bit; yang disimpan di CacheService hanya `sha256(token)`;
  idle TTL 2 jam, absolut 12 jam; logout menghapus sesi server. Token di `sessionStorage` (hilang saat tab ditutup).

## 3. Kontrol keamanan lain

| Ancaman | Kontrol |
|---|---|
| XSS | Semua interpolasi frontend lewat `html\`\`` (auto-escape); URL hanya `http(s)` via `safeUrl`; boot JSON meng-escape `<`. |
| Formula injection Sheets | `Utils.sheetSafe` menambahkan `'` untuk nilai berawalan `= + - @`. |
| Secret leakage | API key/token hanya di Script Properties; `settings.get` hanya mengirim status "terisi/kosong". |
| SSRF / host liar | Allowlist host per sumber + global dan HTTPS-only untuk URL yang diminta; sertifikat TLS divalidasi. (Catatan: `UrlFetchApp` mengikuti redirect — batasi URL sumber ke halaman final yang sudah diverifikasi.) |
| Prompt injection | Konten eksternal dibungkus delimiter, instruksi sistem melarang mengikuti perintah di konten, output di-validate schema & di-*ground* ke teks sumber. |
| Brute force / abuse | Login throttle; rate limit 150 request/menit per token. |
| Webhook spoofing | Shared secret (constant-time compare) + HMAC-SHA256 body opsional; hanya sumber WEBHOOK yang enabled. |
| Race condition / lost update | `LockService` + re-read + patch per field; sync mutex dengan heartbeat. |
| Data demo tercampur | DEMO/TEST memakai spreadsheet terpisah; `DemoData.seed()` menolak di PRODUCTION; semua record demo `isDemo=true` dan berlabel `[DEMO]`. |
| Audit | Semua aksi tulis → `AUDIT_LOG` (password/token diredaksi). Error internal hanya mengembalikan nomor referensi ke klien. |
| Clickjacking | `XFrameOptionsMode.DEFAULT`. |

## 4. Rekomendasi operasional
* Deploy dengan akses **domain Workspace** (bukan "Anyone") bila memungkinkan.
* Rotasi `WEBHOOK_SECRET`, `TELEGRAM_BOT_TOKEN` berkala; jangan pernah menempelkannya di sheet/HTML.
* Batasi editor project Apps Script & spreadsheet ke Super Admin; spreadsheet tidak dibagikan ke user biasa (akses data lewat web app).
