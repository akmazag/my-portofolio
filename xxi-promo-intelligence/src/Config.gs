/**
 * Config.gs
 * Central configuration, enumerations, schema registry and default settings.
 * Everything here is declarative: no file in the project reads a sheet name,
 * column name or enum value from anywhere else.
 */

var APP = {
  NAME: 'XXI Promo Intelligence System',
  SHORT_NAME: 'XXI Promo Intelligence',
  VERSION: '1.0.0',
  TZ: 'Asia/Jakarta',
  DATE_FMT: 'yyyy-MM-dd',
  TS_FMT: "yyyy-MM-dd'T'HH:mm:ssXXX",
  // Apps Script hard limit is 6 min per execution; keep a safety margin.
  EXEC_BUDGET_MS: 4.5 * 60 * 1000,
  // Sheets hard limit is 50,000 chars per cell.
  MAX_CELL_CHARS: 45000,
  MAX_RAW_SNIPPET: 20000,
  SESSION_TTL_SEC: 2 * 60 * 60,          // sliding idle timeout
  SESSION_ABSOLUTE_SEC: 12 * 60 * 60,    // absolute lifetime (re-validated)
  PASSWORD_ITERATIONS: 1500,
  LOGIN_MAX_ATTEMPTS: 5,
  LOGIN_LOCK_SEC: 15 * 60,
  API_RATE_PER_MIN: 150,
  PAGE_SIZE_DEFAULT: 24,
  PAGE_SIZE_MAX: 100
};

/** Script Property keys. Secrets live ONLY in Script Properties. */
var PROP = {
  DB_ID: 'DB_SPREADSHEET_ID',
  DEMO_DB_ID: 'DEMO_SPREADSHEET_ID',
  TEST_DB_ID: 'TEST_SPREADSHEET_ID',
  APP_ENV: 'APP_ENV',                       // PRODUCTION | DEMO
  BACKUP_FOLDER_ID: 'BACKUP_FOLDER_ID',
  GEMINI_KEY: 'GEMINI_API_KEY',
  TELEGRAM_TOKEN: 'TELEGRAM_BOT_TOKEN',
  WA_TOKEN: 'WHATSAPP_ACCESS_TOKEN',
  WA_PHONE_ID: 'WHATSAPP_PHONE_NUMBER_ID',
  WEBHOOK_SECRET: 'WEBHOOK_SECRET',
  PEPPER: 'AUTH_PEPPER',
  SYNC_MUTEX: 'SYNC_MUTEX',
  SYNC_CHECKPOINT: 'SYNC_CHECKPOINT',
  CACHE_VERSION: 'CACHE_VERSION',
  AI_USAGE: 'AI_USAGE'
};

var ROLES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
  MANAGEMENT: 'MANAGEMENT',
  AREA: 'AREA',
  OUTLET: 'OUTLET'
};

var LIFECYCLE = {
  UPCOMING: 'UPCOMING',
  ACTIVE: 'ACTIVE',
  ENDING_SOON: 'ENDING_SOON',
  EXPIRED: 'EXPIRED',
  SUSPENDED: 'SUSPENDED',
  NEEDS_VERIFICATION: 'NEEDS_VERIFICATION'
};

var VERIFICATION = {
  VERIFIED: 'VERIFIED',
  UNVERIFIED: 'UNVERIFIED',
  NEEDS_VERIFICATION: 'NEEDS_VERIFICATION',
  CONFLICT: 'DATA_CONFLICT'
};

var SCOPE = { NATIONAL: 'NATIONAL', REGIONAL: 'REGIONAL', OUTLET: 'OUTLET', UNSPECIFIED: 'UNSPECIFIED' };

var CATEGORIES = {
  CINEMA_TICKET: 'Cinema Ticket',
  FNB: 'Food and Beverage',
  B1G1: 'Buy 1 Get 1',
  CASHBACK: 'Cashback',
  DISCOUNT: 'Discount',
  BUNDLING: 'Bundling',
  CREDIT_CARD: 'Credit Card',
  DEBIT_CARD: 'Debit Card',
  EWALLET: 'E-Wallet',
  QRIS: 'QRIS',
  MEMBERSHIP: 'Membership',
  SPECIAL_EVENT: 'Special Event',
  OUTLET_EXCLUSIVE: 'Outlet Exclusive',
  NATIONAL: 'National Promotion',
  REGIONAL: 'Regional Promotion'
};

/** Distribution platform (where the promo is redeemed / published). */
var PLATFORMS = {
  XXI_WEB: 'Cinema XXI Website',
  XXI_APP: 'Cinema XXI App / m.tix',
  TIX_ID: 'TIX ID',
  BOX_OFFICE: 'Box Office (On-site)',
  PARTNER: 'Partner Channel'
};

/** Payment method (how the customer pays). Separate from category & platform. */
var PAYMENT_METHODS = {
  CREDIT_CARD: 'Credit Card',
  DEBIT_CARD: 'Debit Card',
  EWALLET: 'E-Wallet',
  QRIS: 'QRIS',
  VIRTUAL_ACCOUNT: 'Virtual Account',
  POINTS: 'Points / Rewards',
  CASH: 'Cash'
};

var SOURCE_TYPES = {
  RSS: 'RSS',            // RSS 2.0 / Atom feed
  JSON_API: 'JSON_API',  // documented / authorized JSON endpoint
  HTML: 'HTML',          // authorized web data extraction (JSON-LD, meta, admin pattern)
  GMAIL: 'GMAIL',        // official newsletters in the deployer's mailbox (consented)
  WEBHOOK: 'WEBHOOK',    // push from a source that supports it
  MANUAL: 'MANUAL'       // human input through the Admin UI
};

var HEALTH = {
  HEALTHY: 'HEALTHY', DEGRADED: 'DEGRADED', DOWN: 'DOWN',
  STALE: 'STALE', DISABLED: 'DISABLED', NEVER: 'NEVER_RUN', BLOCKED: 'BLOCKED_BY_ROBOTS'
};

var QUEUE_TYPES = {
  MISSING_FIELDS: 'MISSING_FIELDS',
  DATA_CONFLICT: 'DATA_CONFLICT',
  POSSIBLE_DUPLICATE: 'POSSIBLE_DUPLICATE',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE',
  NOT_FOUND_IN_SOURCE: 'NOT_FOUND_IN_SOURCE',
  AI_FAILURE: 'AI_FAILURE'
};

var EVENTS = {
  NEW_PROMO: 'NEW_PROMO',
  ENDING_SOON: 'ENDING_SOON',
  ENDS_TODAY: 'ENDS_TODAY',
  TERMS_CHANGED: 'TERMS_CHANGED',
  PERIOD_CHANGED: 'PERIOD_CHANGED',
  DATA_CONFLICT: 'DATA_CONFLICT',
  SOURCE_FAILING: 'SOURCE_FAILING',
  DAILY_DIGEST: 'DAILY_DIGEST'
};

/**
 * Hosts the system itself talks to (not promo sources). Source hosts are
 * managed per source in SOURCE_CONFIG.allowedHosts + APP_SETTINGS.
 */
var SYSTEM_HOSTS = ['generativelanguage.googleapis.com', 'api.telegram.org', 'graph.facebook.com', 'docs.google.com'];

/**
 * Column types used by the repository layer:
 *  id, string, text (long), number, bool, json, list (pipe-separated), datetime, date
 * Every table gets audit columns appended automatically (see auditCols_).
 */
function auditCols_() {
  return [
    ['recordStatus', 'string'], ['createdAt', 'datetime'], ['updatedAt', 'datetime'],
    ['createdBy', 'string'], ['updatedBy', 'string'], ['dataVersion', 'number']
  ];
}

var SCHEMA = {
  USERS: { pk: 'userId', prefix: 'USR', audit: true, cols: [
    ['userId', 'id'], ['email', 'string'], ['name', 'string'], ['role', 'string'],
    ['areas', 'list'], ['outlets', 'list'], ['authMethod', 'string'],
    ['passwordHash', 'string'], ['passwordSalt', 'string'], ['mustChangePassword', 'bool'],
    ['telegramChatId', 'string'], ['whatsappNumber', 'string'], ['notifyEmail', 'bool'],
    ['notifyTelegram', 'bool'], ['notifLastReadAt', 'datetime'], ['lastLoginAt', 'datetime']
  ]},
  PROMO_MASTER: { pk: 'promoId', prefix: 'PRM', audit: true, cols: [
    ['promoId', 'id'], ['fingerprint', 'string'], ['title', 'string'], ['normalizedTitle', 'string'],
    ['description', 'text'], ['categories', 'list'], ['platforms', 'list'], ['partnerId', 'string'],
    ['partnerName', 'string'], ['paymentMethods', 'list'], ['discountPercent', 'number'],
    ['discountAmount', 'number'], ['cashbackAmount', 'number'], ['cashbackPercent', 'number'], ['minTransaction', 'number'],
    ['maxDiscount', 'number'], ['promoCode', 'string'], ['startDate', 'date'], ['endDate', 'date'],
    ['applicableDays', 'list'], ['applicableHours', 'string'], ['scope', 'string'], ['regions', 'list'],
    ['ticketType', 'string'], ['productName', 'string'], ['terms', 'text'], ['mechanism', 'text'],
    ['benefitSummary', 'string'], ['imageUrl', 'string'], ['primarySourceUrl', 'string'],
    ['publishedDate', 'date'], ['lastVerifiedAt', 'datetime'], ['lastSeenAt', 'datetime'],
    ['confidenceScore', 'number'], ['verificationStatus', 'string'], ['lifecycleStatus', 'string'],
    ['statusOverride', 'string'], ['featured', 'bool'], ['sourceCount', 'number'],
    ['contentHash', 'string'], ['missingFields', 'list'], ['isDemo', 'bool']
  ]},
  PROMO_SOURCES: { pk: 'refId', prefix: 'REF', audit: true, cols: [
    ['refId', 'id'], ['promoId', 'string'], ['sourceId', 'string'], ['externalId', 'string'],
    ['sourceUrl', 'string'], ['sourceTitle', 'string'], ['contentHash', 'string'],
    ['firstSeenAt', 'datetime'], ['lastSeenAt', 'datetime'], ['missCount', 'number'],
    ['refStatus', 'string'], ['extractedJson', 'json'], ['extractionMethod', 'string'],
    ['confidence', 'number']
  ]},
  PROMO_HISTORY: { pk: 'historyId', prefix: 'HIS', audit: false, cols: [
    ['historyId', 'id'], ['promoId', 'string'], ['changeType', 'string'], ['field', 'string'],
    ['oldValue', 'text'], ['newValue', 'text'], ['sourceId', 'string'], ['changedBy', 'string'],
    ['changedAt', 'datetime'], ['dataVersion', 'number']
  ]},
  PROMO_OUTLETS: { pk: 'mapId', prefix: 'MAP', audit: true, cols: [
    ['mapId', 'id'], ['promoId', 'string'], ['outletId', 'string'], ['matchMethod', 'string']
  ]},
  SOURCE_CONFIG: { pk: 'sourceId', prefix: 'SRC', audit: true, cols: [
    ['sourceId', 'id'], ['name', 'string'], ['sourceGroup', 'string'], ['sourceType', 'string'],
    ['url', 'string'], ['allowedHosts', 'list'], ['partnerId', 'string'], ['defaultPlatforms', 'list'],
    ['defaultPaymentMethods', 'list'], ['enabled', 'bool'], ['verifiedByAdmin', 'bool'],
    ['respectRobots', 'bool'], ['minIntervalMinutes', 'number'], ['maxItemsPerRun', 'number'],
    ['fullListing', 'bool'], ['configJson', 'json'], ['authPropertyKey', 'string'],
    ['legalBasis', 'text'], ['notes', 'text']
  ]},
  SOURCE_HEALTH: { pk: 'sourceId', prefix: 'SRC', audit: false, cols: [
    ['sourceId', 'id'], ['status', 'string'], ['lastAttemptAt', 'datetime'], ['lastSuccessAt', 'datetime'],
    ['lastHttpCode', 'number'], ['lastLatencyMs', 'number'], ['consecutiveFailures', 'number'],
    ['lastError', 'text'], ['lastEtag', 'string'], ['lastModified', 'string'],
    ['lastContentHash', 'string'], ['itemsLastRun', 'number'], ['robotsAllowed', 'string'],
    ['totalRuns', 'number'], ['totalFailures', 'number'], ['updatedAt', 'datetime']
  ]},
  RAW_DATA: { pk: 'rawId', prefix: 'RAW', audit: false, cols: [
    ['rawId', 'id'], ['sourceId', 'string'], ['externalId', 'string'], ['url', 'string'],
    ['title', 'string'], ['contentHash', 'string'], ['contentSnippet', 'text'], ['imageUrl', 'string'],
    ['publishedAt', 'string'], ['fetchedAt', 'datetime'], ['processedAt', 'datetime'],
    ['processStatus', 'string'], ['aiProcessed', 'bool'], ['promoId', 'string'], ['isDemo', 'bool'],
    ['createdAt', 'datetime']
  ]},
  SYNC_LOG: { pk: 'syncId', prefix: 'SYN', audit: false, cols: [
    ['syncId', 'id'], ['triggerType', 'string'], ['startedAt', 'datetime'], ['finishedAt', 'datetime'],
    ['durationMs', 'number'], ['status', 'string'], ['sourcesTotal', 'number'], ['sourcesOk', 'number'],
    ['sourcesFailed', 'number'], ['itemsRetrieved', 'number'], ['newPromos', 'number'],
    ['updatedPromos', 'number'], ['unchangedItems', 'number'], ['aiCalls', 'number'],
    ['failedSources', 'list'], ['message', 'text'], ['initiatedBy', 'string']
  ]},
  ERROR_LOG: { pk: 'errorId', prefix: 'ERR', audit: false, cols: [
    ['errorId', 'id'], ['timestamp', 'datetime'], ['module', 'string'], ['sourceId', 'string'],
    ['severity', 'string'], ['message', 'text'], ['stack', 'text'], ['context', 'json'], ['syncId', 'string']
  ]},
  NOTIFICATION_LOG: { pk: 'notifId', prefix: 'NTF', audit: false, cols: [
    ['notifId', 'id'], ['dedupeKey', 'string'], ['eventType', 'string'], ['promoId', 'string'],
    ['title', 'string'], ['message', 'text'], ['severity', 'string'], ['audienceScope', 'string'],
    ['channels', 'list'], ['channelStatus', 'json'], ['createdAt', 'datetime'], ['isDemo', 'bool']
  ]},
  AUDIT_LOG: { pk: 'auditId', prefix: 'AUD', audit: false, cols: [
    ['auditId', 'id'], ['timestamp', 'datetime'], ['userId', 'string'], ['email', 'string'],
    ['action', 'string'], ['entity', 'string'], ['entityId', 'string'], ['detail', 'json'], ['result', 'string']
  ]},
  APP_SETTINGS: { pk: 'key', prefix: 'SET', audit: false, cols: [
    ['key', 'id'], ['value', 'text'], ['type', 'string'], ['description', 'text'],
    ['updatedAt', 'datetime'], ['updatedBy', 'string']
  ]},
  VERIFICATION_QUEUE: { pk: 'queueId', prefix: 'VQ', audit: true, cols: [
    ['queueId', 'id'], ['promoId', 'string'], ['issueType', 'string'], ['detail', 'json'],
    ['relatedPromoId', 'string'], ['sourceId', 'string'], ['priority', 'string'], ['status', 'string'],
    ['resolution', 'text'], ['resolvedBy', 'string'], ['resolvedAt', 'datetime']
  ]},
  MASTER_OUTLET: { pk: 'outletId', prefix: 'OUT', audit: true, cols: [
    ['outletId', 'id'], ['outletCode', 'string'], ['name', 'string'], ['brand', 'string'],
    ['city', 'string'], ['province', 'string'], ['area', 'string'], ['timezone', 'string'],
    ['address', 'text'], ['aliases', 'list']
  ]},
  MASTER_PARTNER: { pk: 'partnerId', prefix: 'PTR', audit: true, cols: [
    ['partnerId', 'id'], ['name', 'string'], ['partnerType', 'string'], ['aliases', 'list'],
    ['website', 'string'], ['allowedHosts', 'list'], ['defaultPaymentMethods', 'list'], ['logoUrl', 'string']
  ]}
};

/** Logical foreign keys, validated by Database.checkIntegrity(). */
var RELATIONS = [
  { from: 'PROMO_SOURCES', col: 'promoId', to: 'PROMO_MASTER' },
  { from: 'PROMO_SOURCES', col: 'sourceId', to: 'SOURCE_CONFIG' },
  { from: 'PROMO_HISTORY', col: 'promoId', to: 'PROMO_MASTER' },
  { from: 'PROMO_OUTLETS', col: 'promoId', to: 'PROMO_MASTER' },
  { from: 'PROMO_OUTLETS', col: 'outletId', to: 'MASTER_OUTLET' },
  { from: 'PROMO_MASTER', col: 'partnerId', to: 'MASTER_PARTNER', optional: true },
  { from: 'SOURCE_CONFIG', col: 'partnerId', to: 'MASTER_PARTNER', optional: true },
  { from: 'SOURCE_HEALTH', col: 'sourceId', to: 'SOURCE_CONFIG' },
  { from: 'RAW_DATA', col: 'sourceId', to: 'SOURCE_CONFIG' },
  { from: 'VERIFICATION_QUEUE', col: 'promoId', to: 'PROMO_MASTER', optional: true },
  { from: 'NOTIFICATION_LOG', col: 'promoId', to: 'PROMO_MASTER', optional: true }
];

/** Fields whose change is recorded in PROMO_HISTORY. */
var TRACKED_FIELDS = [
  'title', 'description', 'categories', 'platforms', 'partnerId', 'paymentMethods', 'discountPercent',
  'discountAmount', 'cashbackAmount', 'cashbackPercent', 'minTransaction', 'maxDiscount', 'promoCode', 'startDate', 'endDate',
  'applicableDays', 'applicableHours', 'scope', 'regions', 'ticketType', 'productName', 'terms',
  'mechanism', 'imageUrl', 'lifecycleStatus', 'verificationStatus', 'statusOverride', 'featured'
];

/** Fields an extraction may provide (shared by rule engine, AI and manual form). */
var PROMO_FIELDS = [
  'title', 'description', 'categories', 'platforms', 'partnerName', 'paymentMethods', 'discountPercent',
  'discountAmount', 'cashbackAmount', 'cashbackPercent', 'minTransaction', 'maxDiscount', 'promoCode', 'startDate', 'endDate',
  'applicableDays', 'applicableHours', 'scope', 'regions', 'outlets', 'ticketType', 'productName', 'terms',
  'mechanism', 'imageUrl', 'primarySourceUrl', 'publishedDate'
];

/** Defaults written to APP_SETTINGS by setupDatabase(); never overwrite existing values. */
var DEFAULT_SETTINGS = [
  ['SYNC_INTERVAL_MINUTES', '15', 'number', 'Interval sinkronisasi otomatis: 5, 10, 15, 30 atau 60 menit.'],
  ['SYNC_ENABLED', 'true', 'bool', 'Aktifkan sinkronisasi terjadwal.'],
  ['SYNC_PARALLEL_BATCH', '5', 'number', 'Jumlah request independen per UrlFetchApp.fetchAll().'],
  ['FETCH_MAX_RETRIES', '3', 'number', 'Retry maksimal untuk HTTP 429/5xx dan error jaringan.'],
  ['FETCH_BACKOFF_BASE_MS', '800', 'number', 'Basis exponential backoff (ms).'],
  ['ENDING_SOON_DAYS', '3', 'number', 'Promo aktif dianggap ENDING SOON jika berakhir dalam N hari.'],
  ['NEW_PROMO_DAYS', '7', 'number', 'Promo dianggap baru jika pertama terdeteksi dalam N hari.'],
  ['MISS_THRESHOLD', '3', 'number', 'Jumlah sinkronisasi berturut-turut promo tidak ditemukan sebelum masuk Verification Queue.'],
  ['SOURCE_FAIL_ALERT', '3', 'number', 'Kirim notifikasi jika sumber gagal N kali berturut-turut.'],
  ['STALE_AFTER_HOURS', '24', 'number', 'Data sumber ditandai STALE jika tidak berhasil diverifikasi selama N jam.'],
  ['DUP_MERGE_THRESHOLD', '0.82', 'number', 'Skor similarity minimum untuk merge otomatis (0-1).'],
  ['DUP_REVIEW_THRESHOLD', '0.6', 'number', 'Skor similarity minimum untuk masuk antrian POSSIBLE_DUPLICATE.'],
  ['MIN_CONFIDENCE_VERIFIED', '75', 'number', 'Confidence minimum agar promo tidak berstatus Needs Verification.'],
  ['AI_ENABLED', 'false', 'bool', 'Aktifkan Gemini sebagai intelligent extraction engine (opsional).'],
  ['AI_MODEL', 'gemini-2.5-flash', 'string', 'Nama model Gemini. Sesuaikan dengan model yang tersedia di akun Anda.'],
  ['AI_MODE', 'LOW_CONFIDENCE', 'string', 'LOW_CONFIDENCE = AI hanya bila hasil rule < threshold; ALWAYS = setiap konten baru/berubah.'],
  ['AI_CONFIDENCE_TRIGGER', '70', 'number', 'Threshold confidence rule-engine untuk memanggil AI.'],
  ['AI_DAILY_LIMIT', '200', 'number', 'Batas panggilan AI per hari (kontrol biaya).'],
  ['AI_PROCESS_IMAGES', 'false', 'bool', 'Kirim banner promo ke Gemini (hanya jika sumber mengizinkan).'],
  ['ALLOWED_HOSTS', '', 'list', 'Allowlist host global tambahan (pisahkan dengan |).'],
  ['DIGEST_ENABLED', 'true', 'bool', 'Kirim Daily Promo Digest.'],
  ['DIGEST_HOUR', '8', 'number', 'Jam pengiriman Daily Digest (WIB, 0-23).'],
  ['NOTIFY_EMAIL_ENABLED', 'true', 'bool', 'Kanal email aktif.'],
  ['NOTIFY_TELEGRAM_ENABLED', 'false', 'bool', 'Kanal Telegram aktif (butuh TELEGRAM_BOT_TOKEN).'],
  ['TELEGRAM_CHAT_IDS', '', 'list', 'Chat/group ID Telegram penerima broadcast (pisahkan dengan |).'],
  ['NOTIFY_WHATSAPP_ENABLED', 'false', 'bool', 'Kanal WhatsApp Business Cloud API (opsional).'],
  ['WA_API_VERSION', 'v21.0', 'string', 'Versi Graph API WhatsApp Cloud. Sesuaikan dengan versi yang didukung Meta.'],
  ['WA_TEMPLATE_NAME', '', 'string', 'Nama template WhatsApp yang sudah disetujui Meta.'],
  ['WA_TEMPLATE_LANG', 'id', 'string', 'Kode bahasa template WhatsApp.'],
  ['WA_RECIPIENTS', '', 'list', 'Nomor WhatsApp penerima (format internasional, pisahkan |).'],
  ['RAW_RETENTION_DAYS', '90', 'number', 'Hapus RAW_DATA yang tidak terlihat lebih dari N hari.'],
  ['LOG_RETENTION_DAYS', '180', 'number', 'Retensi SYNC_LOG / ERROR_LOG.'],
  ['BACKUP_ENABLED', 'true', 'bool', 'Backup mingguan database ke Google Drive.'],
  ['BACKUP_KEEP', '8', 'number', 'Jumlah file backup yang disimpan.'],
  ['ORG_NAME', 'Cinema XXI — Promo Monitoring', 'string', 'Nama organisasi pada laporan.'],
  ['APP_BASE_URL', '', 'string', 'URL Web App (diisi setelah deploy) untuk tautan di email/Telegram.']
];
