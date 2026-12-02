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
| `WHATSAPP_VERIFY_TOKEN` | *(kosong)* | Token verifikasi `GET /api/chatbot/webhook` untuk Meta WhatsApp Cloud API |
| `WHATSAPP_APP_SECRET` | *(kosong)* | App Secret Meta untuk memvalidasi header `X-Hub-Signature-256` (HMAC SHA-256 atas raw request body) pada `POST /api/chatbot/webhook` |
| `WHATSAPP_ACCESS_TOKEN` | *(kosong)* | Token akses Meta Cloud API (bila kosong, berjalan aman di mode simulator tanpa kirim pesan keluar) |
| `WHATSAPP_PHONE_NUMBER_ID` | *(kosong)* | Phone Number ID nomor uji Meta WhatsApp Cloud API |

---

## 3. Daftar Endpoint Express (`/api/chatbot/*`)

Seluruh endpoint memakai envelope standar backend `{ success, message, data }`:

### 1) `GET /api/chatbot/health`
Memeriksa konektivitas Express ke `AI_SERVICE_URL/ai/health` dan status konfigurasi non-rahasia.

### 2) `GET /api/chatbot/settings` & `PUT /api/chatbot/settings` (Risiko #3)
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
- **`GET /api/chatbot/webhook`**: Verifikasi Meta WhatsApp Cloud API (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`) menggunakan perbandingan token yang tahan terhadap *timing attack* (`503` bila `WHATSAPP_VERIFY_TOKEN` belum diatur, `403` bila token tidak cocok).
- **`POST /api/chatbot/webhook`**: Mendukung 3 format payload sekaligus:
  1. **Meta WhatsApp Cloud API** (`object: "whatsapp_business_account"`, `entry[0].changes[0].value.messages[0]`):
     - **Validasi signature `X-Hub-Signature-256` (wajib, *fail-closed*):** Backend menangkap *raw request body* pada rute `/api/chatbot/webhook` lalu memvalidasi HMAC SHA-256 menggunakan `WHATSAPP_APP_SECRET` dan `crypto.timingSafeEqual` (`503` bila `WHATSAPP_APP_SECRET` belum dikonfigurasi, `401` bila signature tidak tersedia atau tidak valid).
     - **Penanganan event non-teks & duplikasi:** Status event (`statuses` tanpa `messages`) dan tipe pesan tidak didukung (misal `image`) dijawab `200` dengan `{ ignored: true }`. Pesan duplikat berdasarkan `message_id` (`wamid.*`) diabaikan oleh cache deduplikasi dalam memori (TTL 15 menit, maksimal 5.000 entri) agar tidak memicu AI/balasan ganda.
     - **Pengiriman keluar:** Bila `WHATSAPP_ACCESS_TOKEN` dan `WHATSAPP_PHONE_NUMBER_ID` diisi, balasan dikirim via Graph API dengan penanganan error aman tanpa membocorkan token; bila kosong, berjalan aman di `delivery_mode: "simulator"`.
  2. **Twilio WhatsApp Sandbox** (`Body`, `From`, `MessageSid`; juga menangani *status callback* `MessageStatus`/`SmsStatus` dan deduplikasi `MessageSid`).
  3. **Simulator langsung** (`{ "message": "stok telor ada?", "sender_id": "sim-01" }`) sebagai rencana cadangan demonstrasi (Risiko #7).

---

## 4. Audit Keamanan & Keterbatasan Saat Ini

1. **Endpoint Pengaturan Tanpa Autentikasi (`GET/PUT /api/chatbot/settings`):**
   - Saat ini rute `/api/chatbot/settings` (serta `/api/chatbot/respond` dan mode simulator pada `/api/chatbot/webhook`) belum dilindungi autentikasi/otorisasi karena arsitektur kasir MVP belum menerapkan sistem login pengguna.
   - **Risiko:** Pihak luar yang dapat menjangkau server Express dapat membaca atau mengubah `auto_reply_stock_enabled`.
   - **Rekomendasi bertahap (sesuai arsitektur saat ini):** Sebelum deployment publik backend Express, tambahkan proteksi minimal berupa header API key admin khusus server (`CHATBOT_ADMIN_API_KEY` dengan `timingSafeEqual`) pada `PUT /api/chatbot/settings`, batasi CORS secara ketat, dan nonaktifkan payload simulator pada `/api/chatbot/webhook` di lingkungan produksi.
2. **State Pengaturan & Deduplikasi di Memori Aplikasi:**
   - `auto_reply_stock_enabled` dan daftar `message_id` yang sudah diproses disimpan di memori proses Node.js, sehingga nilainya kembali ke default `.env` saat server restart dan tidak dibagikan lintas instance.
   - **Rekomendasi:** Pindahkan persistensi `auto_reply_stock_enabled` ke tabel `dashboard_settings` (atau tabel konfigurasi PostgreSQL baru melalui migration) dan simpan log `message_id` webhook bila backend dijalankan multi-instance.
3. **Verifikasi Signature Twilio:**
   - Validasi HMAC SHA-256 (`X-Hub-Signature-256`) telah diterapkan dan diuji untuk Meta WhatsApp Cloud API. Untuk Twilio Sandbox, validasi `X-Twilio-Signature` belum diimplementasikan.

---

## 5. Cara Menjalankan Pengujian Integrasi

Dari folder `backend/` (setelah `npm install`):

```bash
# Uji otomatis dengan mock AI server lokal & skema PostgreSQL terisolasi (mencakup TC-07/08/10, Risiko #3/#7, signature webhook & deduplikasi)
npm run test:chatbot

# Uji end-to-end langsung terhadap Hugging Face Space publik
node scripts/test-chatbot-api.js --live
```
