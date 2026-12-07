# 01 · Feasibility Study & Source Integration Matrix

> **Status:** source audit *methodology* + *tooling* are delivered and tested. The live audit
> of each third-party domain **must be executed from your Apps Script deployment**. The build
> environment used to write this code has an outbound network allowlist that blocks every
> source domain listed below, so no claim is made here about the current behaviour of any site.

## 1. Prinsip

| Prinsip | Implementasi |
|---|---|
| Tidak mengarang endpoint / token / struktur respons | Seed sumber hanya berisi **root domain resmi**, `enabled=false`, `verifiedByAdmin=false`. Admin wajib memasukkan URL yang sudah diverifikasi. |
| Tidak bypass CAPTCHA / login / anti-bot | `FetchEngine` hanya melakukan GET/HEAD publik dengan User-Agent jujur. Tidak ada rotasi IP, headless browser, cookie login, atau solver CAPTCHA. |
| Patuhi robots.txt | Parser RFC 9309 (`FetchEngine.parseRobots`), dicek sebelum fetch bila `respectRobots=true` (default). Sumber yang diblokir → status `BLOCKED_BY_ROBOTS`. |
| Dasar legal tercatat | Sumber tidak dapat diaktifkan tanpa `verifiedByAdmin=true` **dan** kolom `legalBasis` terisi (kecuali MANUAL/GMAIL/WEBHOOK). |
| Konten eksternal = untrusted | HTML di-strip, disanitasi, prompt AI memakai delimiter + instruksi untuk mengabaikan perintah di dalam konten, output AI divalidasi schema + *grounding check*. |

## 2. Metode audit (Source Feasibility Probe)

Menu **Source Management → Uji kelayakan URL** (`source.probe`, hanya Super Admin) dijalankan dari
server Apps Script sehingga hasilnya mencerminkan akses nyata `UrlFetchApp`:

1. `robots.txt` — diizinkan / tidak untuk User-Agent aplikasi.
2. HTTP status, latensi, ukuran respons.
3. `Content-Type`; dukungan ETag / Last-Modified (conditional request → hemat kuota).
4. Format: **FEED** (jumlah item RSS/Atom), **JSON** (top-level keys), **HTML** (feed `<link rel=alternate>`, JSON-LD, Open Graph, link promo, indikasi SPA/client-rendered).
5. Rekomendasi otomatis (RSS > API resmi > HTML statis berizin > Gmail newsletter > input manual).

Simpan hasil probe (screenshot / salinan JSON) sebagai bukti pada kolom `notes` sumber.

## 3. Source Integration Matrix

Legenda kelayakan: **A** = otomatis penuh bila feed/API resmi tersedia · **B** = otomatis dengan
konfigurasi Admin & izin · **C** = semi-otomatis (newsletter / webhook) · **M** = manual.
Kolom "Metode yang direkomendasikan" adalah urutan yang harus dicoba; hasil probe menentukan pilihan akhir.

| Sumber | Grup | Tipe seed | Metode yang direkomendasikan (urutan) | Risiko utama | Ekspektasi |
|---|---|---|---|---|---|
| Cinema XXI — website resmi | PRIMARY | HTML (disabled) | 1) RSS/feed bila ada · 2) JSON-LD/HTML statis halaman promo bila robots & ToS mengizinkan · 3) Newsletter resmi (Gmail) · 4) Manual | Halaman dirender JS (SPA) → UrlFetchApp tidak bisa membaca | B / C |
| Cinema XXI App / m.tix | PRIMARY | MANUAL | Tidak ada API publik yang diketahui → newsletter / push notif disalin Admin / kerja sama resmi (webhook) | Konten hanya di aplikasi mobile | C / M |
| TIX ID | PRIMARY | HTML (disabled) | Probe halaman promo; bila SPA/terlarang → newsletter/manual; kerja sama → webhook | SPA, ToS | B / M |
| Publikasi resmi (newsletter) | PRIMARY | GMAIL | Langganan newsletter resmi dengan akun deployer → filter Gmail beri label `XXI-PROMO` | Format email berubah; butuh scope Gmail (consent) | C |
| BCA, Mandiri, BRI, BNI, CIMB Niaga | SECONDARY | HTML (disabled) | Probe halaman promo hiburan/bioskop; gunakan JSON-LD/HTML statis bila diizinkan; filter relevansi XXI otomatis | Halaman berat JS, anti-bot, struktur sering berubah | B / M |
| DANA, GoPay, OVO | SECONDARY | HTML (disabled) | Sama seperti bank; banyak promo hanya di aplikasi → manual/newsletter | Konten in-app | B / M |
| ShopeePay | SECONDARY | MANUAL | URL halaman promo harus diverifikasi dulu (tidak di-seed) | Konten in-app | M |
| QRIS | — | (metode bayar) | QRIS adalah standar pembayaran, bukan penerbit promo; promo QRIS dicatat dari sumber penerbitnya (bank/e-wallet/XXI) | — | n/a |
| Media sosial resmi | SECONDARY | (tidak di-seed) | Hanya melalui **API resmi** dengan akun bisnis/izin pemilik akun, lalu dikirim lewat WEBHOOK atau JSON_API berizin. Tidak ada scraping media sosial. | API berbayar / app review / hanya untuk akun sendiri | C / M |
| Partner dengan sistem push | SECONDARY | WEBHOOK | `doPost?source=ID&key=WEBHOOK_SECRET` + HMAC body | Kebocoran secret → rotasi | A |
| Input manual Admin | PRIMARY | MANUAL | Form promo (wajib URL sumber resmi) | Human error → verifikasi | M |

### Keputusan arsitektur dari matrix
* **Multi-adapter** (`SourceAdapters.gs`): RSS, JSON_API, HTML, GMAIL, WEBHOOK, MANUAL — satu pipeline normalisasi/validasi/dedupe untuk semua.
* **Fallback bertingkat**: bila sumber otomatis gagal/diblokir, promo tetap dapat masuk lewat newsletter, webhook atau manual tanpa mengubah kode.
* **Jujur soal "real-time"**: sistem adalah *near-real-time polling* (5/10/15/30/60 menit). UI menampilkan "Sync terakhir berhasil …" dan "bukan real-time".

## 4. Checklist sebelum mengaktifkan sumber

- [ ] Probe dijalankan dari deployment; robots.txt mengizinkan path promo.
- [ ] Ketentuan penggunaan situs dibaca; tidak melarang akses otomatis / penggunaan internal.
- [ ] URL tepat halaman/feed promo (bukan root domain) diisi; `allowedHosts` minimal.
- [ ] `configJson` diisi (mis. `linkPattern`, `itemsPath`) dan diuji dengan **Sync Now**.
- [ ] `legalBasis` diisi (mis. "RSS publik resmi", "izin tertulis no …").
- [ ] `minIntervalMinutes` wajar (≥ 60 menit untuk HTML pihak ketiga).
- [ ] Pantau Source Health 24 jam pertama.
