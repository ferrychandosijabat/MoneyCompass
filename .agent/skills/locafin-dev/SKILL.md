---
name: locafin-dev
description: Development, debugging, testing, and Vercel+Turso deployment guide for the Money Compass personal money manager repository. Use when modifying backend FastAPI routes, SQLite migrations, CSV/PDF/OCR parsers, React/Vite PWA frontend, or deploying to Vercel.
---

# Money Compass Engineering Skill

Panduan teknis untuk AI coding agent yang memelihara atau mengembangkan repositori **Money Compass** (`ferrychandosijabat/MoneyCompass`).

## Golden Rules (Wajib Dipatuhi)

1. **Delta-Only Changes**: Jangan menulis ulang modul yang sudah stabil. Lakukan perubahan minimal yang terarah.
2. **CSV Round-Trip Contract (Sacred)**: Jangan pernah mengubah header atau format ekspor/impor CSV:
   - Header: `Date,Type,Category,Amount,Currency,Memo,Wallet`
   - `Date`: `MM/DD/YYYY, H:MM AM/PM` (tanpa leading zero jam)
   - `Type`: `Expense` | `Income` | `Transfer`
   - `Amount`: negatif untuk `Expense`, positif untuk `Income`/`Transfer`
   - `Wallet`: nama tunggal atau `"{Sumber} -> {Tujuan}"` (dengan spasi)
   - `Memo`: nullable (`""` / `NaN`)
3. **Never Commit Private Data or Secrets**: Jangan pernah `git add` atau commit `data/`, `*.db*`, `*.csv`, `*.pdf`, `.env`, `TURSO_AUTH_TOKEN`, atau `LOKAFIN_AUTH_TOKEN`.
4. **Transfer Isolation**: `Transfer` hanya mengubah saldo `source_wallet` (−) dan `target_wallet` (+). Jangan pernah memasukkannya ke total `Expense`, `Income`, atau realisasi `Budgets`. Tolak self-transfer (`A -> A`).
5. **Decimal & Idempotency**: Gunakan helper `Decimal` (`to_decimal`, `round_money`) untuk kalkulasi uang/rollover, dan pertahankan dukungan header `Idempotency-Key` pada `POST /api/transactions`, `POST /api/debts/{id}/payments`, dan `POST /api/bills/{id}/pay`.
6. **Budget Threshold**: Status `100%` persis adalah **`NEAR LIMIT`** (bukan `OVER BUDGET`). `OVER BUDGET` hanya jika `spent > effective_limit`.
7. **Single Source of Truth (Wajib Ekstrak Komponen/Utilitas Bersama)**: Jika suatu fitur, tampilan UI, atau logika digunakan di **lebih dari satu lokasi**, **wajib** dijadikan komponen bersama di `frontend/src/components/` (mis. `DailyTransactionList`, `TransactionHistoryFilterBar`, `PeriodFilterBar`, `WalletPickerPage`, `CategoryPickerPage`, `OptionSelect`, `ReorderListSheet`, `BottomSheet`, `ConfirmDialog`, `ImageLightbox`, `FeedbackHost`) atau utilitas bersama di `frontend/src/lib/` / `app/core/`. Jangan gunakan `<select>` atau `window.confirm`/`window.alert` bawaan HP; pakai `OptionSelect` dan `ConfirmDialog` / `requestConfirm`.
8. **Multi-User Isolation**: Semua query data di `app/database.py` dan `app/core/*.py` wajib di-scope dengan `get_current_user_id()` (`ContextVar`, default `1`), yang di-bind oleh `auth_middleware` dari cookie `HttpOnly`. Data lama & default test berada di `user_id = 1`.
9. **Istilah UI Konsisten**: Gunakan `Dompet` (bukan `Wallet`) dan `Download` (bukan `Unduh`) secara seragam di seluruh antarmuka.
10. **Selalu Sertakan Git Command untuk Commit & Push**: Setiap kali selesai melakukan perubahan kode/dokumen, **selalu** cantumkan blok perintah PowerShell `git add ...`, `git commit -m "..."`, dan `git push` yang siap disalin di akhir jawaban (pastikan hanya mencakup file yang aman dan tidak pernah menyertakan `.env`, `data/`, `*.db*`, `*.csv`, atau `*.pdf`).

## Architecture Map

- **Vercel Entrypoint:** `api/index.py` → meng-import `app` dari `app/api/main.py`
- **FastAPI Routers:** `app/api/{auth,transactions,budgets,bills,debts,quarantine,ingest,exports}.py`
- **Core Services:** `app/core/{analytics,budgets_service,bills_service,debts_service,quarantine_service,categorizer,deduplicator,export_service}.py`
- **Parsers:** `app/parsers/{csv_handler,ocr_engine,pdf_parser,bca_statement_parser,seabank_statement_parser,bni_statement_parser,id_bank_statement_parsers,receipt_regex}.py` (mendukung BCA, SeaBank, BNI, Mandiri, Bank Jago, BRI, GoPay, ShopeePay)
- **Database & Sync:** `app/database.py` (WAL, `busy_timeout=5000`, `user_version=5`, pre-migration `.db` backup, `users`, `user_id` isolation, `accounts`, `goals`, `subcategories`, `app_settings`, `bulk_mutate_transactions`) & `app/cloud_sync.py` (Turso HRANA v2 `/v2/pipeline` dengan `_HYDRATING` guard + `_mc_sync_meta` revision check `ensure_fresh_from_turso()` untuk warm serverless instances + `_ensure_remote_turso_schema()`)
- **Frontend PWA:** `frontend/src/` (React 18 + Vite 6 + Tailwind + Recharts + `lucide-react`, code-splitting `React.lazy()` + `manualChunks`)
  - Branding & Icon: **`Money Compass`** dengan ikon kompas emas/teal (`/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/apple-touch-icon.png`, `theme_color: #0F172A`, dukungan **Android & iOS Safari PWA** dengan `viewport-fit=cover` dan `safe-area-inset-bottom`).
  - **Prioritas Utama (Dark Mode & Mobile View):** Selalu prioritaskan tampilan **Dark Mode** dan **Mobile View** (PWA Android/iOS). Gunakan komponen bersama untuk toast (`FeedbackHost`, **solid/tidak transparan**, bedakan hijau sukses & merah error), dialog konfirmasi (`ConfirmDialog` / `requestConfirm`), dropdown (`OptionSelect`), reorder (`ReorderListSheet`), dan bottom sheet (`BottomSheet` dengan handle geser ke bawah `< 50%` untuk menutup).
  - Lock screen, Security & Multi-User: `Account.tsx` mendukung setup PIN/password pribadi, edit profil mandiri, hapus akun mandiri (non-admin), manajemen pengguna admin-only (`/api/auth/users`), serta kebijakan pendaftaran + **Invite Code** opsional (`/api/auth/registration-policy`). Cookie sesi `HttpOnly` (+ `Secure` pada HTTPS) ditandatangani HMAC server-only (`SESSION_SECRET`), rate-limit persisten di DB, dan backup ZIP / cloud sync khusus admin.
  - Navigasi & Back HP: `tabHistoryRef` + `navigateTab` di `App.tsx` menyimpan riwayat tab; `popstate` + event `mc-back` memundurkan sub-halaman/tab bertahap, dan di root `Transaction` menampilkan toast double-back untuk keluar. Tombol `+` di bottom nav membuka **Tambah Cepat** (`QuickEntrySheet`) dan **Tambah Manual** (`TransactionPage`).
  - Shared Transaction UI: `DailyTransactionList.tsx` dipakai bersama di `Dashboard.tsx`, `CategoriesWallets.tsx`, `CategoriesDashboard.tsx`, & `StatisticView.tsx` (termasuk mode **Pilih Beberapa / Bulk Actions** untuk ubah kategori, pindah dompet, & hapus massal); warna ikon transaksi memakai warna **kategori** untuk `Expense`/`Income` dan warna **dompet** untuk `Transfer`. Klik transaksi di mana pun membuka `TransactionPage.tsx`.
  - Input & Productivity Helpers: `CurrencyInput.tsx` (pemisah ribuan otomatis `.` dengan nilai raw numerik string), `TransferFeeField.tsx` (opsi **Biaya Admin (Opsional)** saat `Transfer` dengan fallback kategori otomatis), dan `MemoSuggestionChips.tsx` (`GET /api/transactions/memo-suggestions` dengan debounce & isolasi `user_id`/`account_id`).
  - Goals & Debts: `Goals.tsx` mendukung tabungan tertaut ke dompet (**Potong dari Dompet** via `WalletPickerPage`) serta form penuh Tambah/Edit Goal; `Debts.tsx` memakai halaman penuh (`list`, `add`/`edit`, `detail` + `Tambah Pokok`, `repay`), mendukung `installment_months` dengan pembagian sisa ke bulan awal dan opsi bayar **1 Bulan** atau **Sekaligus**.
  - Full-Page CRUD, Trend & Reset: `RecurringBills.tsx` (tambah/edit, `future_preview_enabled`, `ConfirmDialog`), `Budgets.tsx` (tambah/edit, `Budget Variabel` vs `Fix Spending`, `ConfirmDialog`), `InsightsHub.tsx` (scoped `account_id`, form penuh Karantina & Patungan dengan picker bersama), `StatisticView.tsx` (`GET /api/monthly-trend` grafik 6 bulan, toggle `Pengeluaran`/`Pemasukan` `income_structure`, & drill-down kategori ke `DailyTransactionList`), `CalendarView.tsx` (filter `account_id`, ikon warna kategori/dompet, & tombol 1-tap `Catat Bayar` pada proyeksi tagihan), `QuickEntrySheet.tsx` (chip **Template Transaksi** 1-tap), dan `SettingsHub.tsx` (**Reset Data** per akun / semua data dengan konfirmasi PIN/Password via `POST /api/settings/reset-data`).
  - Drafts: `useFormDraft.ts` (`mc_draft_*` di `localStorage`) + konfirmasi `ConfirmDialog` saat batal.
  - Offline: `offlineQueue.ts` (`mc_offline_queue`) + `frontend/public/sw.js` (network-first HTML, stale-while-revalidate aset statis, bypass `/api/*`).

## Known Vercel & Serverless Gotchas

1. **Jangan tambahkan rewrite `{ "source": "/api/(.*)", "destination": "/api/index.py" }` di `vercel.json`!**
   - Pada proyek Vercel dengan `framework: "fastapi"`, rewrite tersebut mengubah `request.url.path` di FastAPI menjadi `/api/index.py`, sehingga `/api/auth/status` dan `/api/health` tidak dikenali sebagai public path dan terkena `401`.
2. **Jangan rewrite aset statis atau file PWA ke `/index.html`!**
   - Pertahankan negative lookahead di `vercel.json`:
     ```json
     "rewrites": [
       { "source": "/((?!api/|assets/|icons/|manifest\\.json|sw\\.js).*)", "destination": "/index.html" }
     ]
     ```
3. **OpenCV (`cv2`) wajib tetap lazy-import di `app/parsers/ocr_engine.py`!**
   - `rapidocr-onnxruntime` menarik `opencv-python` non-headless yang membutuhkan `libxcb.so.1` (tidak tersedia di Linux serverless Vercel). Import top-level `cv2` akan membuat seluruh app crash (`FUNCTION_INVOCATION_FAILED`).
4. **Environment Vercel:** Pastikan `VERCEL_SUPPORT_LARGE_FUNCTIONS=1` aktif dan `LOKAFIN_DB_PATH=/tmp/lokafin.db`.
5. **Auth Cookie:** Gunakan `HttpOnly` cookie (`lokafin_token`) lewat `POST /api/auth/login`. Jangan menyimpan token mentah di `localStorage` atau query URL.
6. **Turso Cold-Start Race:** Di `app/cloud_sync.py`, selalu bungkus `init_db()` dengan `_HYDRATING` saat `pull_from_turso()` agar seed default tidak menimpa data cloud.

## Verification Checklist

Sebelum commit perubahan:

1. **Backend / Logic:**
   ```powershell
   .\.venv\Scripts\python.exe -m pytest -q
   ```
   (Target: semua test lulus — saat ini **79 passed**.)
2. **Frontend (jika mengubah `frontend/`):**
   ```powershell
   Push-Location frontend; npm run build; Pop-Location
   ```
   (Target: `tsc -b && vite build` keluar dengan exit code `0`.)
3. **Git Safety:**
   ```powershell
   git status -s
   ```
   Pastikan tidak ada `.env`, `.db`, `.csv`, `.pdf`, atau `data/` yang ikut ter-stage.
4. **Deploy & Git Command:** Di akhir setiap perubahan, **selalu berikan perintah `git add`, `git commit`, dan `git push`** yang siap dijalankan user (tanpa menyertakan data privat/rahasia). Setelah push ke branch `main`, Vercel otomatis build & deploy ke `https://money-compass-app.vercel.app`. Verifikasi `/api/auth/status` (`200`), `/api/health` (`200`, `last_error: null`), `/manifest.json` (`200`), dan `/assets/*.js` (`200`).
