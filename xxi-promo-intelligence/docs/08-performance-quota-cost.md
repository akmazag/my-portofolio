# 08 · Performance Report, Quota & Cost Estimate

## 1. Optimasi yang diterapkan
| Area | Teknik |
|---|---|
| Fetch | `UrlFetchApp.fetchAll` per gelombang (paralel, maks 1 request/host/gelombang = sopan), conditional request ETag/If-Modified-Since (304 → tanpa parsing), content hash → item tidak berubah tidak diproses ulang, backoff per sumber yang gagal, `minIntervalMinutes` per sumber. |
| Waktu eksekusi | Budget 4,5 menit per run; checkpoint + trigger continuation; mutex mencegah run ganda. |
| Sheets | Satu `getValues()` per tabel per eksekusi (memo), tulis batch: patch per baris yang berubah + `appendRows` untuk log; tanpa formula. |
| Cache | CacheService versioned per tabel (invalidate otomatis saat commit), chunk > 100 KB; dashboard cache 5 menit per signature user, filter options 30 menit. |
| AI | Hanya untuk konten baru/berubah, mode `LOW_CONFIDENCE`, limit harian, schema JSON (tanpa retry parsing bebas). |
| Frontend | Satu file HTML (tanpa request aset tambahan selain font), request dedupe + cache klien, debounce pencarian 350 ms, pagination server-side (24/30 baris), lazy image `IntersectionObserver`, skeleton loading, respons basi diabaikan (sequence id). |
| Notifikasi | Dedupe key, email digabung per user per run. |

## 2. Hasil uji lokal (mock Apps Script, data DEMO)
Diukur di build environment dengan `tools/run-tests.js` dan `tools/ui-check.js` — **bukan** angka Apps Script produksi:

| Uji | Hasil |
|---|---|
| 26 skenario backend (`runAllTests`) | 26/26 lulus, ± 0,2 detik |
| UI 19 halaman × 2 viewport (1440 px & 390 px) | 0 console error, 0 dialog bawaan browser, 0 horizontal overflow |
| Akses AREA ke `user.list` | Ditolak backend (`FORBIDDEN`) |

Latensi nyata `google.script.run` umumnya ratusan milidetik hingga ~1–2 detik per panggilan dan
sangat dipengaruhi ukuran spreadsheet; ukur di deployment Anda via kolom `ms` pada respons `api()`
dan `durationMs` di SYNC_LOG.

## 3. Kuota Apps Script (referensi — verifikasi di halaman *Quotas for Google Services* karena dapat berubah)
| Kuota | Akun konsumen (gmail.com) | Google Workspace |
|---|---|---|
| Durasi per eksekusi | 6 menit | 6 menit |
| Total runtime trigger / hari | 90 menit | 6 jam |
| UrlFetch calls / hari | 20.000 | 100.000 |
| Penerima email / hari | 100 | 1.500 |
| Trigger per user per script | 20 | 20 |
| Properties value / total | 9 KB / 500 KB | sama |
| Cache value / TTL maks | 100 KB / 6 jam | sama |
| Sel spreadsheet | 10 juta | 10 juta |

### Estimasi pemakaian
Asumsi: 12 sumber aktif, interval 15 menit (96 run/hari), rata-rata 20 detik per run (mayoritas 304/hash sama).

| Sumber daya | Per hari | Catatan |
|---|---|---|
| Runtime trigger | 96 × 20 dtk ≈ **32 menit** (+ digest & maintenance < 2 menit) | Akun konsumen: aman tetapi < 90 menit; bila run rata-rata > 50 dtk gunakan interval 30 menit. Workspace: longgar. |
| UrlFetch | 96 × 12 ≈ 1.150 + halaman detail (followLimit) + robots (cache) ≈ **1.500–3.000** | Jauh di bawah 20.000. |
| Interval 5 menit | 288 run/hari | Hanya disarankan untuk Workspace dan sumber dengan feed/ETag. |
| Email | digest (1/user) + notifikasi gabungan | 50 user ≈ 50–150/hari → butuh Workspace bila > 100. |
| Sel spreadsheet | PROMO_MASTER ±45 kolom; 10.000 promo ≈ 450 rb sel; RAW/log dipangkas retensi | Kapasitas bertahun-tahun; migrasi BigQuery bila > ~50.000 promo. |

## 4. Estimasi biaya
| Komponen | Biaya |
|---|---|
| Apps Script, Sheets, Drive, Gmail, MailApp | Termasuk akun Google / lisensi Workspace yang sudah ada. |
| Telegram Bot API | Tanpa biaya. |
| Gemini API | **Rumus:** `panggilan/hari × (token input × harga input + token output × harga output)`. Per panggilan ± 1.500–3.000 token input (teks dipotong) + ± 300–600 token output. Contoh volume: `AI_DAILY_LIMIT` 200 → maks 200 panggilan/hari; mode `LOW_CONFIDENCE` biasanya jauh di bawah itu karena hanya konten baru/berubah yang lemah hasil rule-nya. Masukkan harga per token model pilihan Anda dari halaman harga resmi Google AI (tier gratis/berbayar berbeda dan dapat berubah). |
| WhatsApp Cloud API | Ditagih Meta per percakapan/pesan template sesuai kategori & negara — cek tarif resmi Meta. Opsional; nonaktif secara default. |
| BigQuery (bila migrasi) | Storage & query on-demand; volume promo ini kecil (MB), biasanya masuk free tier — cek harga resmi. |

## 5. Rekomendasi kapasitas
* Konsumen: interval 15–30 menit, ≤ 10 sumber otomatis, AI `LOW_CONFIDENCE`.
* Workspace: interval 10–15 menit; 5 menit hanya untuk sumber feed/API dengan ETag.
* Pantau `SYNC_LOG.durationMs` mingguan; jika p95 > 3 menit, kurangi `followLimit`/`maxItemsPerRun` atau pisahkan sumber berat ke interval lebih panjang.
