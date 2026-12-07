# XXI Promo Intelligence System

Aplikasi web enterprise berbasis **Google Apps Script** (HTML Service + JavaScript + CSS, tanpa framework)
untuk mengumpulkan, memvalidasi, mengklasifikasikan, dan menampilkan promo Cinema XXI dari sumber resmi
(website/app XXI, TIX ID, newsletter resmi, bank, e-wallet, webhook partner, input manual) dengan
**near-real-time polling** (5/10/15/30/60 menit), database Google Sheets, RBAC 5 role, notifikasi, dan laporan PDF/Excel/CSV.

![Dashboard](docs/screenshots/desktop-dashboard.png)

## Fitur utama
* **Source Adapter Pattern** — RSS, JSON API berizin, HTML publik berizin (JSON-LD/pola Admin), Gmail newsletter, Webhook, Manual.
* **FetchEngine** — `fetchAll` paralel, retry + exponential backoff (429/5xx, `Retry-After`), ETag/If-Modified-Since, robots.txt (RFC 9309), host allowlist, HTTPS-only.
* **Ekstraksi** rule-based bahasa Indonesia (tanggal, rupiah, persen, kode, hari, jam) + **Gemini opsional** dengan JSON schema, temperature 0, *grounding check*, anti prompt-injection.
* **Dedupe & master record** — fingerprint + similarity, merge lintas sumber, `DATA_CONFLICT` & `POSSIBLE_DUPLICATE` ke Verification Center.
* **Lifecycle** UPCOMING / ACTIVE / ENDING SOON / EXPIRED / SUSPENDED / NEEDS VERIFICATION (WIB/WITA/WIT). Promo **tidak pernah dihapus** dan tidak di-expire karena satu sinkronisasi gagal.
* **Sync engine** — mutex, checkpoint & continuation (batas 6 menit Apps Script), health monitoring per sumber, Sync Now.
* **RBAC** Super Admin / Admin / Management / Area / Outlet + row-level scoping di backend; login Google Workspace atau password ter-hash.
* **Notifikasi** in-app, email, Telegram, WhatsApp Cloud API (opsional), Daily Digest 08:00 WIB, deduplikasi.
* **UI** navy–putih–abu–emerald, sidebar + mobile drawer (tanpa bottom nav), skeleton, toast, modal konfirmasi (tanpa `alert()`), searchable dropdown, tabel responsif, image preview, countdown, offline indicator.

## Struktur
```
src/            # project Apps Script (push dengan clasp)
  appsscript.json
  Code.gs Config.gs Utils.gs Database.gs CacheManager.gs Auth.gs Permission.gs AuditService.gs
  FetchEngine.gs SourceRegistry.gs SourceAdapters.gs ParserEngine.gs AIExtraction.gs ValidationEngine.gs
  DuplicateEngine.gs PromoService.gs SyncEngine.gs TriggerManager.gs NotificationService.gs
  ReportService.gs MasterDataService.gs Tests.gs
  Index.html Styles.html Scripts.html Components.html Login.html Sidebar.html
  Dashboard.html PromoExplorer.html PromoDetail.html PromoCalendar.html Analytics.html Reports.html
  SourceManagement.html VerificationCenter.html Notifications.html MasterData.html UserManagement.html
  Logs.html Settings.html
tools/          # mock Apps Script (Node), test runner, preview server, UI check (Playwright)
docs/           # dokumentasi + screenshots
```

## Mulai cepat
```bash
npm i -g @google/clasp && clasp login
cp .clasp.json.example .clasp.json   # isi scriptId, atau: clasp create --rootDir src
clasp push
```
Di editor Apps Script jalankan **`setupDatabase()`** lalu **`setupTriggers()`**, kemudian *Deploy → Web app*.
Detail: [docs/05-deployment-guide.md](docs/05-deployment-guide.md).

Uji lokal tanpa akun Google:
```bash
node tools/run-tests.js          # 26 skenario + syntax check HTML
node tools/preview-server.js     # UI + backend asli, data DEMO → http://localhost:8765
node tools/ui-check.js           # Playwright: 19 halaman × desktop/mobile
```

## Dokumentasi
| # | Dokumen |
|---|---|
| 01 | [Feasibility Study & Source Integration Matrix](docs/01-feasibility-study.md) |
| 02 | [Architecture, DFD, ERD, Database Schema](docs/02-architecture.md) |
| 03 | [Role Permission Matrix & Security](docs/03-security-and-roles.md) |
| 04 | [Design System](docs/04-design-system.md) |
| 05 | [Deployment Guide (DB setup & trigger setup)](docs/05-deployment-guide.md) |
| 06 | [API & Integration Configuration](docs/06-api-configuration.md) |
| 07 | [Troubleshooting](docs/07-troubleshooting.md) |
| 08 | [Performance, Quota & Cost](docs/08-performance-quota-cost.md) |
| 09 | [Testing](docs/09-testing.md) |

## Batasan yang disengaja
* **Bukan real-time push** — polling terjadwal; UI selalu menampilkan waktu sinkronisasi/verifikasi terakhir.
* Tidak ada bypass CAPTCHA, login, anti-bot, atau robots.txt. Sumber yang hanya tersedia di aplikasi mobile/SPA diarahkan ke newsletter resmi, webhook kerja sama, atau input manual.
* Katalog sumber bawaan hanya berisi root domain resmi dan **nonaktif**; URL promo final harus diverifikasi Admin dengan *Uji kelayakan URL* dari deployment. Kelayakan tiap sumber belum diuji terhadap situs aslinya karena lingkungan build memblokir domain tersebut — lihat dokumen 01.
* Data DEMO/TEST selalu di spreadsheet terpisah dan berlabel `[DEMO]`.
