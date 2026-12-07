# 06 · API & Integration Configuration Guide

> Setiap integrasi baru dianggap **belum terbukti** sampai diuji terhadap layanan aslinya
> (Settings → Integrasi & trigger → tombol *Tes*, atau Source Management → *Sync Now*).

## 1. Gemini (AI extraction — opsional)
1. Buat API key di Google AI Studio.
2. Script Properties: `GEMINI_API_KEY = <key>`.
3. Settings → Sistem: `AI_ENABLED = true`, `AI_MODEL` (default `gemini-2.5-flash` — **sesuaikan dengan model yang tersedia di akun Anda**), `AI_MODE` (`LOW_CONFIDENCE` hemat biaya / `ALWAYS`), `AI_DAILY_LIMIT`.
4. Settings → Integrasi → **Tes Gemini** (`AIExtraction.selfTest`) harus mengembalikan JSON sesuai schema.

Request: `POST https://generativelanguage.googleapis.com/v1beta/models/{AI_MODEL}:generateContent` header `x-goog-api-key`,
`generationConfig.responseMimeType=application/json` + `responseSchema`, `temperature 0`.
Aturan: AI hanya dipanggil untuk konten **baru/berubah** (content hash), field yang tidak ada di teks harus `null`,
nilai yang tidak ditemukan di teks sumber ditolak (*grounding*) dan promo diberi `NEEDS_VERIFICATION`. Gagal → fallback rule engine + antrian `AI_FAILURE`.
`AI_PROCESS_IMAGES=true` mengirim banner (≤ 4 MB) — aktifkan hanya bila ketentuan sumber mengizinkan.

## 2. Konfigurasi sumber (`SOURCE_CONFIG.configJson`)
| Tipe | Kunci `configJson` | Contoh |
|---|---|---|
| RSS | — (URL feed) | `{}` |
| JSON_API | `itemsPath`, `fields{externalId(default id), title, url, text(default description), imageUrl(default image), publishedAt, startDate, endDate, promoCode, partnerName, terms}` (nilai = path bertitik di dalam item), `authHeader`, `authPrefix` | `{"itemsPath":"data.promos","fields":{"title":"name","url":"link","endDate":"period.end"}}` + `authPropertyKey: "PARTNER_X_TOKEN"` |
| HTML | `useJsonLd`, `linkPattern` (regex link detail), `itemPattern` (regex dengan named groups `title`,`url`,`text`,`image`), `pageAsItem`, `followLimit` (maks halaman detail per run), `refreshHours` | `{"useJsonLd":true,"linkPattern":"/promo/[a-z0-9-]+","followLimit":10,"refreshHours":24}` |
| GMAIL | `label` atau `query`, `fromAllowlist`, `maxThreads` | `{"label":"XXI-PROMO","fromAllowlist":["newsletter@domain-resmi"]}` |
| WEBHOOK | — | lihat §5 |
| MANUAL | — | form Tambah promo |

Semua tipe juga menerima `relevanceKeywords` (mis. `["xxi","bioskop","nonton"]`) untuk menyaring item sumber SECONDARY yang tidak terkait bioskop; tanpa itu dipakai filter relevansi bawaan.

Token sumber disimpan di Script Property bernama `authPropertyKey`, dikirim sebagai
`{authHeader|Authorization}: {authPrefix|"Bearer "}{token}`. Hanya gunakan endpoint yang terdokumentasi / diizinkan pemiliknya.

## 3. Gmail newsletter
1. Dengan akun deployer, berlangganan newsletter resmi (Cinema XXI / bank / e-wallet).
2. Buat filter Gmail → label `XXI-PROMO`.
3. Sumber "Publikasi Resmi Cinema XXI (Newsletter)" → isi `fromAllowlist` → centang verifikasi → aktifkan.
Scope `https://mail.google.com/` diperlukan (`GmailApp`); hanya membaca thread berlabel/terquery.

## 4. Telegram
1. Buat bot via @BotFather → Script Property `TELEGRAM_BOT_TOKEN`.
2. Tambahkan bot ke grup/kirim `/start`; ambil `chat_id` (mis. via `getUpdates` dari browser Anda sendiri).
3. Settings: `NOTIFY_TELEGRAM_ENABLED = true`, `TELEGRAM_CHAT_IDS = -100xxxx|12345` dan/atau isi `telegramChatId` per user.
4. **Tes Telegram**. Endpoint: `POST https://api.telegram.org/bot<token>/sendMessage` (`parse_mode: HTML`).

## 5. WhatsApp Business Cloud API (opsional)
1. Siapkan Meta Business app, nomor WhatsApp Business, **template pesan yang sudah disetujui** dengan satu variabel body `{{1}}`.
2. Script Properties: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`.
3. Settings: `NOTIFY_WHATSAPP_ENABLED=true`, `WA_API_VERSION` (sesuaikan versi Graph API yang didukung), `WA_TEMPLATE_NAME`, `WA_TEMPLATE_LANG`, `WA_RECIPIENTS`.
4. Endpoint: `POST https://graph.facebook.com/{version}/{phoneNumberId}/messages` (type `template`). Pesan bebas di luar jendela 24 jam tidak didukung oleh WhatsApp — karena itu memakai template.

## 6. Webhook partner (push)
```
POST {WEB_APP_URL}?source={sourceId}&key={WEBHOOK_SECRET}
Content-Type: application/json
{"items":[{"externalId":"P-123","title":"…","text":"…","url":"https://…","imageUrl":"https://…","publishedAt":"2026-12-01"}],
 "signature":"<hex HMAC-SHA256(JSON.stringify(items), WEBHOOK_SECRET)>"}
```
Respons: `{"ok":true,"accepted":N}`. Maks 50 item per request; item masuk `RAW_DATA` dan diproses pada sinkronisasi berikutnya.
Apps Script tidak dapat membaca header request, sehingga secret dikirim di query string (wajib HTTPS) dan body dapat ditandatangani HMAC.

## 7. Email
`MailApp` (scope `script.send_mail`). Notifikasi digabung per user per sinkronisasi; daily digest jam `DIGEST_HOUR` WIB.
Sisa kuota terlihat di Settings → Integrasi.
