# 09 · Testing

## Di Apps Script
Jalankan `runAllTests()` dari editor. Suite membuat **spreadsheet TEST terpisah**, memakai transport
HTTP & AI tiruan (`MockHttp`, `AIExtraction.setTransport`), tidak memasang trigger, dan tidak
menyentuh database produksi. Hasil di *Executions → Logs*.

## Di lokal (Node ≥ 18, tanpa akun Google)
```bash
node tools/run-tests.js      # syntax-check semua <script> HTML + 26 skenario backend di mock Apps Script
node tools/preview-server.js # UI + backend asli dengan data DEMO di http://localhost:8765
node tools/ui-check.js       # (Playwright) 19 halaman × desktop/mobile, overflow, console error, RBAC, screenshot
```
Login preview (DEMO saja): `owner@demo.invalid` / `DemoPreview2026`, role Area: `area@demo.invalid`.
`tools/gas-mock.js` mengemulasikan SpreadsheetApp, PropertiesService, CacheService (batas 100 KB),
LockService, Utilities, XmlService, MailApp, ScriptApp, HtmlService (scriptlet) — `UrlFetchApp` sengaja
dinonaktifkan sehingga tidak ada request jaringan nyata.

## Cakupan skenario wajib
| Skenario dari spesifikasi | Test |
|---|---|
| Promo baru | Promo baru terdeteksi, diekstrak & diverifikasi |
| Promo duplikat | Duplikat dari sumber yang sama · Promo lintas platform digabung · Judul mirip benefit beda (POSSIBLE_DUPLICATE) |
| Promo berubah periode | Perubahan periode → history + PERIOD_CHANGED + DATA_CONFLICT |
| Promo tanpa tanggal | NEEDS_VERIFICATION + MISSING_FIELDS |
| Promo khusus outlet | scope OUTLET + mapping + akses per outlet |
| Promo kedaluwarsa | EXPIRED, tanpa NEW_PROMO |
| Sumber gagal / respons kosong | HTTP 500 → DEGRADED, data dipertahankan · respons kosong tidak meng-expire |
| Rate limit | 429 → retry + backoff |
| Keamanan | allowlist host · unauthorized ditolak backend · webhook secret salah ditolak |
| Konkurensi & batas waktu | trigger bersamaan → SKIPPED_LOCKED · checkpoint & continuation |
| AI | AI gagal → fallback · grounding check (AI tidak boleh mengarang) |
| Notifikasi | tidak terduplikasi |
| Data | konsistensi cache · laporan & CSV · integritas referensial |
| Parser | tanggal Indonesia, nominal/persen/kode/hari/jam, robots.txt, lifecycle |

Data uji berlabel `[DEMO]`, memakai domain `*.invalid`, dan dipisahkan dari produksi.
