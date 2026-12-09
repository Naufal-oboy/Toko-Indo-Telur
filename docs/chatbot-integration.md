# Kontrak Integrasi Backend Express ↔ AI Service & WhatsApp Nomor Uji

Dokumen ini menjelaskan integrasi Tahap 3 (`FR-10`, `FR-11`, `BR-08`, `TC-07`, `TC-08`, `TC-10`, Risiko #3 & #7) antara **Backend Express (`backend/`)**, **AI Service publik (`ai-service/`)**, dan **Webhook / Simulator WhatsApp nomor uji**.

---

## 1. Alur Arsitektur (*Read-Only* Terhadap Stok)

```text
WhatsApp Nomor Uji / Simulator
        │
        ▼
Backend Express (/api/chatbot/*)
  ├── Membaca produk aktif PostgreSQL secara READ-ONLY (SELECT ... WHERE is_active = TRUE)
  ├── Menyisipkan status toggle pemilik (auto_reply_stock_enabled)
  └── Memanggil AI Service Publik (https://winsencoded-toko-indo-telur-ai.hf.space)
        ├── Model ML klasifikasi intent (tfidf_linear_svc)
        ├── Pencocokan produk toleran typo (RapidFuzz)
        └── Google Gemini API (gemini-3.5-flash-lite) + Factuality Guard + Fallback Aturan
```

**Jaminan `BR-08`:** `backend/src/services/chatbot.service.js` hanya mengeksekusi `SELECT ... FROM products WHERE is_active = TRUE`. Chatbot **tidak pernah** mengubah tabel `products`, `transactions`, maupun `stock_movements`.

---

## 2. Variabel Lingkungan (`backend/.env`)

Salin dari `backend/.env.example` (jangan commit `.env` ke GitHub):

| Variabel | Default / Contoh | Keterangan |
| --- | --- | --- |
| `AI_SERVICE_URL` | `https://winsencoded-toko-indo-telur-ai.hf.space` | URL publik FastAPI AI Service (atau `http://localhost:8000` saat lokal) |
| `AI_SERVICE_API_KEY` | *(kosong)* | Opsional — diisi sama dengan `AI_SERVICE_API_KEY` di AI Service bila proteksi `X-API-Key` diaktifkan |
| `AI_SERVICE_TIMEOUT_MS` | `20000` | Batas waktu permintaan ke AI Service (ms) |
| `CHATBOT_AUTO_REPLY_STOCK_ENABLED` | `true` | Nilai awal toggle jawaban stok otomatis (Risiko #3) |
| `CHATBOT_ALLOW_AI_SAMPLE_FALLBACK` | `true` | Izinkan fallback katalog contoh saat PostgreSQL belum aktif di mode demo |
| `CHATBOT_ADMIN_API_KEY` | `replace_with_a_strong_random_secret` | Secret wajib server-side untuk endpoint administrasi chatbot; gunakan nilai acak kuat dan jangan masukkan ke frontend atau log |
| `CHATBOT_SIMULATOR_ENABLED` | `false` | Payload simulator langsung hanya aktif bila bernilai tepat `true` dan `NODE_ENV` bukan `production`; selalu ditolak di production |
| `WHATSAPP_VERIFY_TOKEN` | *(kosong)* | Token verifikasi `GET /api/chatbot/webhook` untuk Meta WhatsApp Cloud API |
| `WHATSAPP_APP_SECRET` | *(kosong)* | App Secret Meta untuk memvalidasi header `X-Hub-Signature-256` (HMAC SHA-256 atas raw request body) pada `POST /api/chatbot/webhook` |
| `WHATSAPP_ACCESS_TOKEN` | *(kosong)* | Token akses Meta Cloud API (bila kosong, berjalan aman di mode simulator tanpa kirim pesan keluar) |
| `WHATSAPP_PHONE_NUMBER_ID` | *(kosong)* | Phone Number ID nomor uji Meta WhatsApp Cloud API |
| `WHATSAPP_GRAPH_API_VERSION` | `v21.0` | Versi Graph API Meta untuk pengiriman balasan teks |
| `WHATSAPP_OUTBOUND_TIMEOUT_MS` | `10000` | Batas waktu panggilan outbound ke Meta WhatsApp Cloud API (ms) |

---

## 3. Daftar Endpoint Express (`/api/chatbot/*`)

Seluruh endpoint memakai envelope standar backend `{ success, message, data }`:

### 1) `GET /api/chatbot/health`
Memeriksa konektivitas Express ke `AI_SERVICE_URL/ai/health` dan status konfigurasi non-rahasia.

### 2) `GET /api/chatbot/settings` & `PUT /api/chatbot/settings` (Risiko #3)
Seluruh endpoint administrasi berikut memerlukan `Authorization: Bearer <CHATBOT_ADMIN_API_KEY>`: `GET/PUT /api/chatbot/settings`, `POST /api/chatbot/respond`, `GET /api/chatbot/deliveries`, `GET /api/chatbot/deliveries/:id`, `POST /api/chatbot/deliveries/recover-stale`, dan `POST /api/chatbot/deliveries/:id/retry`. Kredensial tidak valid mendapat `401`; konfigurasi key yang belum tersedia mendapat `503`; secret tidak dikirim ke klien atau log.

Konfigurasikan secret hanya pada server dan kirim header berikut dari client administrasi tepercaya:
```text
CHATBOT_ADMIN_API_KEY=replace_with_a_strong_random_secret
```
```http
Authorization: Bearer <CHATBOT_ADMIN_API_KEY>
```

Mengambil atau mengubah toggle `auto_reply_stock_enabled` oleh pemilik toko:
```json
PUT /api/chatbot/settings
{ "auto_reply_stock_enabled": false }
```
Saat bernilai `false`, pertanyaan `cek_stok` langsung mengarahkan pelanggan ke balasan manual pemilik, dan `cek_harga` menjawab harga tanpa membocorkan status stok.

### 3) `POST /api/chatbot/predict-intent` (`TC-10`)
Validasi pesan melalui Express lalu meneruskan ke `POST {AI_SERVICE_URL}/ai/predict-intent`.
```json
{ "message": "stok telor ada?" }
```

### 4) `POST /api/chatbot/respond` (`TC-07`, `TC-08`, `TC-10`)
Endpoint ini memerlukan Admin API Key seperti yang dijelaskan pada endpoint administrasi.
Membaca produk aktif dari PostgreSQL secara *read-only*, menyisipkan status `auto_reply_stock_enabled`, memanggil `POST {AI_SERVICE_URL}/ai/chatbot/respond`, serta menyediakan *backend emergency fallback* jika layanan AI tidak terjangkau.
```json
{
  "message": "harga gulaa berapa?",
  "sender_id": "test-user-01",
  "channel": "simulator",
  "use_generative": true,
  "simulate_failure": false
}
```

### 5) `GET /api/chatbot/webhook` & `POST /api/chatbot/webhook` (WhatsApp Nomor Uji + Simulator — Risiko #7)
- Jalur webhook Meta bersifat publik dan **tidak** menggunakan Admin API Key: Meta tetap dapat melakukan verifikasi `GET` dan mengirim `POST` yang ditandatangani.
- **`GET /api/chatbot/webhook`**: Verifikasi Meta WhatsApp Cloud API (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`) menggunakan perbandingan token tahan *timing attack* (`503` bila `WHATSAPP_VERIFY_TOKEN` belum diatur, `403` bila token tidak cocok).
- **`POST /api/chatbot/webhook`**: Mendukung 2 format payload sekaligus:
  1. **Meta WhatsApp Cloud API** (`object: "whatsapp_business_account"`, `entry[0].changes[0].value.messages[0]`):
     - **Validasi signature `X-Hub-Signature-256` (*fail-closed*):** Menangkap *raw request body* khusus rute `/api/chatbot/webhook` lalu memvalidasi HMAC SHA-256 memakai `WHATSAPP_APP_SECRET` dan `crypto.timingSafeEqual` (`503` bila secret belum dikonfigurasi, `401` bila signature tidak ada/tidak valid/body dimodifikasi).
     - **Event non-teks:** Status event (`statuses`) dan tipe pesan non-teks (`image`, dll.) dijawab `200` `{ ignored: true }`.
     - **Outbound:** Bila `WHATSAPP_ACCESS_TOKEN` & `WHATSAPP_PHONE_NUMBER_ID` tersedia, balasan dikirim ke Meta Graph API (`Messages`); bila kosong, berjalan aman di `delivery_mode: "simulator"` dengan `sent: false`.
  2. **Simulator langsung** (`{ "message": "stok telor ada?", "sender_id": "sim-01" }`) hanya tersedia untuk development/test saat `CHATBOT_SIMULATOR_ENABLED=true`; defaultnya nonaktif dan selalu ditolak (`403`) jika `NODE_ENV=production`. Pembatasan ini tidak memengaruhi payload Meta.

Contoh request simulator (`POST /api/chatbot/webhook`):
```json
{
  "message": "harga gulaa berapa?",
  "sender_id": "sim-01"
}
```
Contoh response ketika outbound Meta berhasil (dengan kredensial terkonfigurasi):
```json
{
  "success": true,
  "message": "Pesan webhook diproses dan balasan terkirim ke provider",
  "data": {
    "provider": "meta_whatsapp",
    "message_id": "wamid.HBgM...",
    "delivery": {
      "sent": true,
      "status": "sent",
      "delivery_mode": "whatsapp_cloud_api",
      "http_status": 200,
      "outbound_message_id": "wamid.out.123"
    },
    "delivery_record": {
      "id": 1,
      "provider": "meta_whatsapp",
      "external_message_id": "wamid.HBgM...",
      "processing_status": "ready",
      "delivery_status": "sent",
      "attempt_count": 1,
      "outbound_message_id": "wamid.out.123"
    },
    "chatbot": { "...": "..." }
  }
}
```

### 6) Outbox Delivery Persistence, Status Pengiriman & Retry Terkontrol
Backend mencatat setiap pesan webhook ber-ID (`wamid.*` / `MessageSid`) ke tabel PostgreSQL **`webhook_deliveries`** (`005_webhook_deliveries.sql`, `UNIQUE(provider, external_message_id)`):

| `delivery_status` | `failure_kind` | Penyebab & Perilaku Sistem |
| --- | --- | --- |
| `processing` | — | Sedang diproses AI atau dikirim ke provider. Lease memakai waktu PostgreSQL dan berlangsung minimal 60 detik, atau timeout terkait ditambah grace period 30 detik (yang lebih besar). Duplicate dengan lease aktif diabaikan (`already_processing`). |
| `pending` | `temporary` atau `null` | Menunggu dikirim (mode simulator, HTTP `408`/`429`/`5xx`, atau `EXTERNAL_UNREACHABLE`). Saat webhook masuk ulang atau retry terkontrol dipanggil, **balasan AI tersimpan dipakai ulang tanpa memanggil AI Service lagi**. |
| `sent` | `null` | Provider menerima pesan (`HTTP 2xx`, `outbound_message_id` dicatat, `recipient_ref` dibersihkan menjadi `NULL`). Retry webhook maupun `/retry` tidak mengirim ulang (`already_sent`). |
| `failed` | `definitive` | Kegagalan definitif (`HTTP 400`, `401`, `403`, `404`, `422`). Tidak di-retry otomatis oleh webhook; hanya bisa dicoba ulang manual setelah memperbaiki konfigurasi (`force_retry: true`). |
| `unknown` | `ambiguous_timeout` | Request outbound ke provider mengalami timeout (`EXTERNAL_TIMEOUT`); pesan mungkin sudah diterima provider tetapi respons HTTP hilang. **Tidak di-retry otomatis** untuk mencegah balasan ganda; butuh verifikasi manual + `confirm_unknown_retry: true`. |

Endpoint inspeksi dan retry terkontrol:
- **`GET /api/chatbot/deliveries?status=pending&limit=50`**: Melihat daftar delivery tanpa memaparkan nomor tujuan mentah (`recipient_ref` disembunyikan, hanya `recipient_hash`).
- **`GET /api/chatbot/deliveries/:id`**: Melihat detail status delivery.
- **`POST /api/chatbot/deliveries/:id/retry`**: Mengirim ulang balasan tersimpan tanpa memanggil AI Service. Body opsional: `{ "confirm_unknown_retry": false, "force_retry": false }`. Menolak `409` bila status `sent`, `processing`, `unknown` (tanpa konfirmasi), atau `failed` (tanpa `force_retry`).
- **`POST /api/chatbot/deliveries/recover-stale`**: Operasi admin berbatas batch; body opsional `{ "limit": 50 }` dengan rentang 1–200. Stale AI tanpa `reply_text` diubah menjadi state retryable untuk **menunggu redelivery Meta**; sistem tidak menyimpan teks pelanggan sehingga tidak memanggil AI dari scheduler. Stale outbound yang sudah memiliki `reply_text` menjadi `unknown`, mempertahankan `recipient_ref`, dan **tidak** mengirim request Meta otomatis. Respons hanya mengembalikan jumlah `inspected`, `released_processing`, `marked_unknown`, dan `ignored`.

Lease memakai `NOW()` PostgreSQL dan token klaim internal. Token mencegah worker yang lease-nya sudah hilang menimpa hasil AI atau hasil dispatch worker yang lebih baru. Endpoint recovery memakai transaksi dan `FOR UPDATE SKIP LOCKED`, sehingga eksekusi bersamaan tidak memproses row yang sama dua kali.

---

## 4. Audit Keamanan, Privasi & Keterbatasan Saat Ini

1. **Keterbatasan Idempotensi Provider & Timeout Ambigu:**
   - Pada kondisi timeout outbound (`EXTERNAL_TIMEOUT`), Meta WhatsApp Cloud API bisa saja sudah menerima dan mengirim pesan ke pelanggan sementara respons HTTP terputus. Karena WhatsApp Messaging API tidak selalu menyediakan *idempotency key* untuk pengiriman teks biasa, sistem menandai status sebagai `unknown` dan menolak retry otomatis agar tidak terjadi pesan ganda.
  - Lease kedaluwarsa pada pengiriman juga bukan bukti Meta belum menerima pesan. Recovery hanya menandainya `unknown`; operator harus melakukan rekonsiliasi sebelum memakai `confirm_unknown_retry: true`. Sistem tidak menjanjikan pengiriman exactly-once.
2. **Endpoint Admin dan Simulator:**
  - `/api/chatbot/settings`, `/api/chatbot/respond`, dan `/api/chatbot/deliveries*` memakai `CHATBOT_ADMIN_API_KEY` melalui header Bearer dan perbandingan tahan timing attack. CORS bukan pengganti autentikasi.
  - Payload simulator di `/api/chatbot/webhook` nonaktif secara default dan tidak dapat diaktifkan di production. Webhook Meta tetap menggunakan token verifikasi dan signature HMAC sendiri, bukan Admin API Key.
3. **Penyimpanan Pengaturan & Retensi Data Webhook:**
   - `auto_reply_stock_enabled` disimpan pada row singleton tabel PostgreSQL `chatbot_settings` melalui migration `011_chatbot_settings.sql`. Saat row belum tersedia, backend memakai `CHATBOT_AUTO_REPLY_STOCK_ENABLED` (default `true`); setelah perubahan melalui `PUT /api/chatbot/settings`, nilai dan `updated_at` dibaca dari PostgreSQL sehingga bertahan setelah restart.
   - Kegagalan baca/tulis `chatbot_settings` menghasilkan respons error `500`; backend tidak mengembalikan sukses dengan nilai default ketika database gagal.
   - Tabel ini terpisah dari `dashboard_settings` karena tabel dashboard hanya menerima `TIMESTAMPTZ` untuk metadata `lastBackup`/`lastSync`. Dashboard JSON backup/restore dan sinkronisasi transaksi tidak mengubah pengaturan chatbot.
   - Sebaliknya, tracking delivery dan deduplikasi webhook kini **persisten di PostgreSQL (`webhook_deliveries`)** sehingga bertahan setelah restart/multi-instance (dengan fallback cache memori hanya bila koneksi DB terputus saat demo lokal).
   - **Minimisasi & Retensi Data:** Tabel `webhook_deliveries` **tidak menyimpan raw payload webhook maupun pesan asli pelanggan**. `recipient_ref` otomatis dihapus (`NULL`) saat status `sent`. Catatan lama dapat dibersihkan secara berkala (retensi default **30 hari**) dengan memanggil `purgeExpiredWebhookDeliveries({ retentionDays: 30 })`.

---

## 5. Cara Menjalankan Pengujian Integrasi

Dari folder `backend/` (setelah `npm install` dan `npm run migrate`):

```bash
# Uji otomatis dengan mock AI, mock Meta Graph API & skema PostgreSQL terisolasi
npm run test:chatbot

# Uji end-to-end langsung terhadap Hugging Face Space publik
node scripts/test-chatbot-api.js --live
```

Tes mock mencakup lease aktif, AI stale yang diproses ulang setelah redelivery signed, klaim AI paralel satu pemenang, stale outbound menjadi `unknown` tanpa dispatch, retensi `recipient_ref`, retry `unknown` dengan konfirmasi, serta perlindungan `sent`. Tes tersebut tidak membuktikan pengiriman WhatsApp live.
