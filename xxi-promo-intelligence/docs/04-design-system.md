# 04 · Design System

Seluruh token ada di `src/Styles.html` (`:root`). Tanpa framework CSS/JS eksternal; satu-satunya
aset eksternal adalah font **Inter** (Google Fonts) dengan fallback system font.

## Warna
| Token | Nilai | Pemakaian |
|---|---|---|
| `--navy-900` / `--navy-950` | `#0B1F3A` / `#071427` | Identitas: sidebar, heading, tombol primer |
| `--navy-700` | `#1C3A66` | Bar chart, avatar |
| `--emerald-600` / `--emerald-700` | `#059669` / `#047857` | Aksen: CTA "Buka sumber resmi", benefit, fokus, link |
| `--emerald-50` | `#ECFDF5` | Latar badge aktif / item aktif |
| `--gray-50 … --gray-900` | `#F7F9FB … #0F172A` | Latar, border, teks sekunder |
| Semantik | info `#2563EB`, warn `#B45309`, danger `#B91C1C`, violet `#6D28D9` | Badge status, alert — latar selalu lembut (`*-bg`) |

Status lifecycle → badge: Active (emerald) · Ending Soon (amber) · Upcoming (biru) · Expired (abu) · Suspended (merah) · Needs Verification (violet).

## Tipografi & spasi
* Inter 400/500/600/700; skala `11.5 / 12.5 / 14 (base) / 15 / 17 / 20 / 24 / 30 px`.
* Grid spasi 4 px (`--sp-1` … `--sp-12`); radius `6 / 10 / 14 / 18 px`; bayangan `xs → lg` yang lembut.

## Layout
* Desktop: sidebar 264 px (dapat di-collapse ke ikon) + topbar sticky 64 px + konten maks 1440 px.
* < 1024 px: sidebar menjadi **drawer** (hamburger + overlay, tutup dengan Esc / klik overlay). **Tidak ada bottom navigation.**
* Tidak ada horizontal overflow: `min-width: 0` di semua grid/flex child, tabel bertipe `t-stack` berubah menjadi kartu per baris < 760 px, teks panjang memakai `.truncate` / `.break`. Diverifikasi otomatis oleh `tools/ui-check.js` (390 px & 1440 px).

## Komponen (`src/Components.html`, namespace `UI`)
| Komponen | API |
|---|---|
| Ikon SVG inline (≈50 ikon) | `<span data-icon="tag" data-size="16">` atau `UI.icon(name, size)` |
| Professional Login Screen | `Login.html` (Google Workspace + email/password, toggle password, pesan error inline) |
| Loading Screen | `#boot` di `Index.html` |
| Skeleton | `UI.skeletonLines/Cards/Kpis/Table` |
| Toast | `UI.toast(msg, 'ok'|'warn'|'err')` |
| Modal / Confirmation Dialog | `UI.modal({...})`, `UI.confirm({...}) → Promise` (dengan input alasan opsional) — **tidak memakai `alert/confirm` bawaan browser** (dicek oleh ui-check) |
| Logout Confirmation | `App.confirmLogout()` |
| Empty / Error state | `UI.emptyState(...)`, `UI.errorState(title, msg, retryFn)` |
| Offline indicator | `#offline-bar` + toast saat koneksi pulih; request ditolak dengan kode `OFFLINE` |
| Responsive Data Table | `UI.table(columns, rows)` + `UI.pager(result)` |
| Searchable Dropdown | `UI.sdd(host, {options, value, onChange})` — keyboard ↑ ↓ Enter |
| Notification Badge | `#bell-count`, `[data-unread]` di sidebar |
| Image Preview Modal | `UI.imagePreview(url)` — gambar dimuat lazy (`IntersectionObserver`) |
| Promo card / mini item / bars / countdown | `UI.promoCard`, `UI.miniItem`, `UI.bars`, `UI.countdown(el, endYmd, 'WIB'|'WITA'|'WIT')` |

## Aksesibilitas
Fokus terlihat (`--ring`), `aria-label` untuk tombol ikon, modal `role=dialog aria-modal`, Esc menutup modal/drawer/popover,
`prefers-reduced-motion` dihormati, kontras teks utama ≥ 4.5:1 terhadap latar.

## Screenshot
Lihat `docs/screenshots/` (dibuat otomatis oleh `tools/ui-check.js` dari data DEMO).
