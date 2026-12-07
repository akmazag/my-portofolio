# 02 · Architecture, DFD, ERD & Database Schema

## 1. Arsitektur

```mermaid
flowchart LR
  subgraph Sources[Sumber resmi]
    RSS[RSS / Atom]:::s; API[JSON API berizin]:::s; HTML[HTML publik berizin]:::s
    GM[Gmail newsletter]:::s; WH[Webhook partner]:::s; MAN[Input manual]:::s
  end
  subgraph GAS[Google Apps Script — V8]
    TR[TriggerManager<br/>time-driven 5–60 mnt] --> SE[SyncEngine<br/>mutex · checkpoint · budget 4.5 mnt]
    SE --> SA[SourceAdapters]
    SA --> FE[FetchEngine<br/>fetchAll · retry/backoff · ETag · robots · allowlist]
    SA --> PE[ParserEngine<br/>RSS/JSON/JSON-LD/HTML/Gmail]
    PE --> RE[RuleExtractor + Classifier]
    RE --> AI[AIExtraction<br/>Gemini opsional · schema · grounding]
    AI --> VE[ValidationEngine<br/>confidence · missing fields]
    VE --> DE[DuplicateEngine<br/>fingerprint · similarity · conflict]
    DE --> PS[PromoService<br/>master record · history · lifecycle · queue]
    PS --> NS[NotificationService<br/>in-app · email · Telegram · WhatsApp]
    API_RPC[Code.gs api&#40;token, action, payload&#41;<br/>RBAC + row scoping + rate limit] --> PS
    API_RPC --> RS[ReportService PDF/XLSX/CSV]
    PS --> DB[(Database.gs<br/>Repository + CacheManager)]
  end
  Sources --> SA
  WH -->|doPost + secret + HMAC| GAS
  DB --> SH[(Google Sheets — 16 sheet)]
  UI[HtmlService SPA<br/>google.script.run] --> API_RPC
  classDef s fill:#ECFDF5,stroke:#059669
```

**Lapisan**

| Lapisan | File | Tanggung jawab |
|---|---|---|
| Presentation | `Index.html`, `Styles.html`, `Scripts.html`, `Components.html`, 13 page `.html` | SPA tanpa framework; template `html\`\`` auto-escape; router hash; cache & dedupe request |
| API | `Code.gs` | Satu entry point `api()`; setiap route mendeklarasikan permission; rate limit; error code standar |
| Service | `PromoService`, `NotificationService`, `ReportService`, `MasterDataService`, `SourceRegistry`, `Auth`, `Permission`, `AuditService` | Logika bisnis |
| Collection | `SyncEngine`, `TriggerManager`, `SourceAdapters`, `FetchEngine`, `ParserEngine`, `AIExtraction`, `ValidationEngine`, `DuplicateEngine` | Pipeline pengumpulan |
| Data | `Database.gs` (repository), `CacheManager.gs` | Akses Sheets, lock, patch commit, cache versioned — siap dimigrasi ke BigQuery dengan mengganti repository |

## 2. Data Flow Diagram

### Level 0
```mermaid
flowchart LR
  SRC[Sumber resmi] -->|konten promo| SYS((XXI Promo Intelligence))
  ADM[Admin] -->|konfigurasi, verifikasi, input manual| SYS
  SYS -->|dashboard, laporan| USR[Management / Area / Outlet]
  SYS -->|email, Telegram, WhatsApp| USR
```

### Level 1 — sinkronisasi
```mermaid
flowchart TB
  T[Trigger / Sync Now] --> L{Mutex bebas?}
  L -- tidak --> SK[SYNC_LOG: SKIPPED_LOCKED]
  L -- ya --> R[Pilih sumber runnable<br/>enabled · verified · interval · backoff]
  R --> F[Fetch paralel per gelombang<br/>1 request/host/gelombang]
  F -->|304 / hash sama| U[Unchanged → hemat AI]
  F -->|gagal| H[SOURCE_HEALTH ↑failures<br/>data lama DIPERTAHANKAN]
  F -->|konten baru/berubah| RAW[(RAW_DATA)]
  RAW --> X[Rule extraction → AI opsional → validasi]
  X --> D{Dedupe}
  D -- SAME_SOURCE/EXACT --> UPD[Update lastSeen]
  D -- MERGE --> M[Gabung ke master + PROMO_SOURCES]
  D -- MERGE_CONFLICT --> C[DATA_CONFLICT → VERIFICATION_QUEUE]
  D -- NEW --> N[PROMO_MASTER baru]
  N & M & C --> HI[(PROMO_HISTORY)]
  N & M & C --> EV[Event → NOTIFICATION_LOG (dedupe key)]
  R --> MS[Promo tidak terlihat ≥ MISS_THRESHOLD<br/>→ NOT_FOUND_IN_SOURCE (tidak di-expire)]
  X -.->|batas 4.5 mnt| CP[Checkpoint + continuation trigger]
```

## 3. ERD

```mermaid
erDiagram
  PROMO_MASTER ||--o{ PROMO_SOURCES : "dikonfirmasi oleh"
  PROMO_MASTER ||--o{ PROMO_HISTORY : "riwayat"
  PROMO_MASTER ||--o{ PROMO_OUTLETS : "berlaku di"
  PROMO_MASTER ||--o{ VERIFICATION_QUEUE : "butuh review"
  PROMO_MASTER ||--o{ NOTIFICATION_LOG : "memicu"
  MASTER_OUTLET ||--o{ PROMO_OUTLETS : ""
  MASTER_PARTNER ||--o{ PROMO_MASTER : "partner"
  MASTER_PARTNER ||--o{ SOURCE_CONFIG : "pemilik sumber"
  SOURCE_CONFIG ||--|| SOURCE_HEALTH : "status"
  SOURCE_CONFIG ||--o{ PROMO_SOURCES : ""
  SOURCE_CONFIG ||--o{ RAW_DATA : "mengambil"
  USERS ||--o{ AUDIT_LOG : "melakukan"
  PROMO_MASTER { string promoId PK; string fingerprint; string title; date startDate; date endDate; string lifecycleStatus; string verificationStatus; number confidenceScore; string partnerId FK }
  PROMO_SOURCES { string refId PK; string promoId FK; string sourceId FK; string externalId; string contentHash; number missCount }
  PROMO_HISTORY { string historyId PK; string promoId FK; string field; text oldValue; text newValue }
  PROMO_OUTLETS { string mapId PK; string promoId FK; string outletId FK }
  SOURCE_CONFIG { string sourceId PK; string sourceType; string url; bool enabled; bool verifiedByAdmin }
  SOURCE_HEALTH { string sourceId PK; string status; number consecutiveFailures }
  RAW_DATA { string rawId PK; string sourceId FK; string externalId; string contentHash }
  VERIFICATION_QUEUE { string queueId PK; string promoId FK; string issueType; string status }
  MASTER_OUTLET { string outletId PK; string outletCode; string area; string timezone }
  MASTER_PARTNER { string partnerId PK; string name; string partnerType }
  USERS { string userId PK; string email; string role; string passwordHash }
```

Relasi divalidasi oleh `DB.checkIntegrity()` (menu Settings → Pemeliharaan) berdasarkan `RELATIONS` di `Config.gs`.

## 4. Database schema (Google Sheets)

Satu spreadsheet per environment (**PRODUCTION / DEMO / TEST** — terpisah total). Semua sel
disimpan sebagai teks (`@`) lalu di-*type* saat dibaca; nilai yang diawali `= + - @` diberi
apostrof (anti formula injection). Header baris 1 dibekukan.

Kolom audit pada tabel `audit: true`: `recordStatus` (ACTIVE/INACTIVE/DELETED), `createdAt`,
`updatedAt`, `createdBy`, `updatedBy`, `dataVersion` (optimistic version).

| # | Sheet | PK | Kolom utama | Catatan |
|---|---|---|---|---|
| 1 | USERS | userId | email, name, role, areas, outlets, authMethod, passwordHash, passwordSalt, mustChangePassword, telegramChatId, whatsappNumber, notifyEmail, notifyTelegram, notifLastReadAt, lastLoginAt | Hash PBKDF-style iterasi HMAC-SHA256 + pepper (Script Property). Tidak ada plaintext. |
| 2 | PROMO_MASTER | promoId | fingerprint, title, normalizedTitle, description, categories, platforms, partnerId, partnerName, paymentMethods, discountPercent, discountAmount, cashbackAmount, cashbackPercent, minTransaction, maxDiscount, promoCode, startDate, endDate, applicableDays, applicableHours, scope, regions, ticketType, productName, terms, mechanism, benefitSummary, imageUrl, primarySourceUrl, publishedDate, lastVerifiedAt, lastSeenAt, confidenceScore, verificationStatus, lifecycleStatus, statusOverride, featured, sourceCount, contentHash, missingFields, isDemo | Master record hasil dedupe. Tidak pernah dihapus permanen. |
| 3 | PROMO_SOURCES | refId | promoId, sourceId, externalId, sourceUrl, sourceTitle, contentHash, firstSeenAt, lastSeenAt, missCount, refStatus, extractedJson, extractionMethod, confidence | Satu baris per (sumber × item). |
| 4 | PROMO_HISTORY | historyId | promoId, changeType, field, oldValue, newValue, sourceId, changedBy, changedAt, dataVersion | Append-only. |
| 5 | PROMO_OUTLETS | mapId | promoId, outletId, matchMethod | |
| 6 | SOURCE_CONFIG | sourceId | name, sourceGroup, sourceType, url, allowedHosts, partnerId, defaultPlatforms, defaultPaymentMethods, enabled, verifiedByAdmin, respectRobots, minIntervalMinutes, maxItemsPerRun, fullListing, configJson, authPropertyKey, legalBasis, notes | `authPropertyKey` = NAMA Script Property, bukan token. |
| 7 | SOURCE_HEALTH | sourceId | status, lastAttemptAt, lastSuccessAt, lastHttpCode, lastLatencyMs, consecutiveFailures, lastError, lastEtag, lastModified, lastContentHash, itemsLastRun, robotsAllowed, totalRuns, totalFailures | |
| 8 | RAW_DATA | rawId | sourceId, externalId, url, title, contentHash, contentSnippet, imageUrl, publishedAt, fetchedAt, processedAt, processStatus, aiProcessed, promoId, isDemo | Retensi `RAW_RETENTION_DAYS`. |
| 9 | SYNC_LOG | syncId | triggerType, startedAt, finishedAt, durationMs, status, sourcesTotal/Ok/Failed, itemsRetrieved, newPromos, updatedPromos, unchangedItems, aiCalls, failedSources, message, initiatedBy | |
| 10 | ERROR_LOG | errorId | timestamp, module, sourceId, severity, message, stack, context, syncId | Context diredaksi. |
| 11 | NOTIFICATION_LOG | notifId | dedupeKey, eventType, promoId, title, message, severity, audienceScope, channels, channelStatus, createdAt, isDemo | Dedupe key mencegah notifikasi ganda. |
| 12 | AUDIT_LOG | auditId | timestamp, userId, email, action, entity, entityId, detail, result | Password/token diredaksi. |
| 13 | APP_SETTINGS | key | value, type, description, updatedAt, updatedBy | ±36 setting default (lihat `DEFAULT_SETTINGS`). |
| 14 | VERIFICATION_QUEUE | queueId | promoId, issueType, detail, relatedPromoId, sourceId, priority, status, resolution, resolvedBy, resolvedAt | issueType: DATA_CONFLICT, MISSING_FIELDS, POSSIBLE_DUPLICATE, LOW_CONFIDENCE, NOT_FOUND_IN_SOURCE, AI_FAILURE |
| 15 | MASTER_OUTLET | outletId | outletCode, name, brand, city, province, area, timezone (WIB/WITA/WIT), address, aliases | |
| 16 | MASTER_PARTNER | partnerId | name, partnerType, aliases, website, allowedHosts, defaultPaymentMethods, logoUrl | |

### Lifecycle (Asia/Jakarta, per zona outlet)
`statusOverride=SUSPENDED` → **SUSPENDED** · tanggal tidak lengkap/invalid → **NEEDS_VERIFICATION** ·
hari ini < start → **UPCOMING** · hari ini > end → **EXPIRED** · sisa ≤ `ENDING_SOON_DAYS` → **ENDING_SOON** · selain itu **ACTIVE**.
Promo **tidak** di-expire karena hilang dari satu sinkronisasi: `missCount` naik, dan setelah
`MISS_THRESHOLD` berturut-turut hanya masuk antrian `NOT_FOUND_IN_SOURCE`.

### Migrasi ke BigQuery
Semua akses data melalui `DB.table(name)` (load/find/insert/update/commit). Untuk migrasi:
implementasikan repository yang sama di atas BigQuery Advanced Service (`BigQuery.Jobs.query` /
`insertAll`), skema kolom diambil langsung dari `SCHEMA` di `Config.gs`; service layer tidak berubah.
