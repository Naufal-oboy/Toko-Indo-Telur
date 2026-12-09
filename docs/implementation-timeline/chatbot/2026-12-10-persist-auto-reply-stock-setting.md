# Persist auto-reply stock setting ke PostgreSQL

> Date: 2026-12-10
> Status: verified
> Change type: feature
> Scope: backend chatbot settings, PostgreSQL migration, integration test

## Curated intent

Toggle `auto_reply_stock_enabled` harus tetap berlaku setelah backend diinisialisasi ulang, tanpa mengubah endpoint atau envelope response chatbot.

## Acceptance criteria

- Row settings yang tersedia dibaca dari PostgreSQL.
- PUT settings menyimpan boolean dan `updated_at`.
- Row yang belum ada memakai default `CHATBOT_AUTO_REPLY_STOCK_ENABLED` (default `true`).
- Kegagalan database tidak menghasilkan response sukses palsu.
- Endpoint chatbot dan katalog read-only tetap kompatibel.

## Scope dan non-goals

Perubahan hanya mencakup toggle jawaban stok otomatis. `dashboard_settings`, dashboard JSON backup/restore, sinkronisasi transaksi, autentikasi, webhook WhatsApp, dan frontend tidak diubah perilakunya.

## Outcome

Backend sekarang mengambil settings secara async dari PostgreSQL. Nilai yang disimpan bertahan lintas koneksi pool dan restart proses; migration tidak membuat row awal agar default environment tetap berlaku sampai owner menyimpan perubahan.

## Implementation

- Migration [`011_chatbot_settings.sql`](../../../backend/src/database/migrations/011_chatbot_settings.sql) menambahkan tabel singleton `chatbot_settings`.
- [`chatbot.service.js`](../../../backend/src/services/chatbot.service.js) mengganti object runtime dengan query parameterized dan menerima pool injeksi untuk pengujian.
- [`chatbot.controller.js`](../../../backend/src/controllers/chatbot.controller.js) menggunakan `async/await` dan mengembalikan `500` saat persistence settings gagal.
- [`test-chatbot-api.js`](../../../backend/scripts/test-chatbot-api.js) memverifikasi default, row persisted, pembacaan melalui pool baru, error database, dan regression endpoint.

## Verification

- `npm.cmd run test:chatbot` — lulus pada schema PostgreSQL terisolasi; seluruh integration/regression test chatbot lulus.
- `npm.cmd run migrate` — lulus; migration `011_chatbot_settings.sql` diterapkan pada database lokal.
- `npm.cmd run db:verify` — lulus; 9 tabel aplikasi dan seluruh constraint test diverifikasi, data uji di-rollback.
- `node --check` pada service, controller, test harness, dan verifier — lulus.
- Problems check pada file service/controller/test — tidak ada error.

## Maintenance notes

Jangan memakai `dashboard_settings` untuk toggle ini karena kolom `value` bertipe `TIMESTAMPTZ` dan dipakai oleh metadata `lastBackup`/`lastSync`. Query settings wajib gagal secara eksplisit ketika PostgreSQL tidak tersedia; hanya row yang belum ada yang boleh memakai default environment.

## Related documentation

- [`docs/chatbot-integration.md`](../../chatbot-integration.md)
- [`docs/database-schema.md`](../../database-schema.md)
- [`docs/testing-log-ai.md`](../../testing-log-ai.md)
