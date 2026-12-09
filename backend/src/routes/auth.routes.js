import { randomInt } from "node:crypto";
import { Router } from "express";
import { pool } from "../config/database.js";
import { sendMetaWhatsappTextReply } from "../services/chatbot.service.js";
import {
  clearSessionCookie, createSession, hashPassword, hashToken, isValidPassword, normalizeDisplayName,
  normalizePhone, normalizeUsername, publicUser, readSessionToken, requireAuth, setSessionCookie, verifyPassword,
} from "../auth.js";
import { createRateLimiter } from "../middleware/rate-limit.middleware.js";

const router = Router();
export const loginRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.LOGIN_RATE_LIMIT_MAX || 30),
  message: "Terlalu banyak percobaan login. Coba lagi sebentar.",
});
export const forgotRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.FORGOT_RATE_LIMIT_MAX || 15),
  message: "Terlalu banyak permintaan OTP. Coba lagi sebentar.",
});
export const resetRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.RESET_RATE_LIMIT_MAX || 25),
  message: "Terlalu banyak percobaan reset password. Coba lagi sebentar.",
});
const maxFailures = 5;
const lockWindowMs = 15 * 60 * 1000;
// ponytail: failed-login counts live in this process's memory and reset on restart; move them to PostgreSQL if the API ever runs as several processes.
const failures = new Map();

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function lockedOut(username) {
  const entry = failures.get(username);
  if (entry && entry.resetAt <= Date.now()) failures.delete(username);
  return (failures.get(username)?.count ?? 0) >= maxFailures;
}

function recordFailure(username) {
  const now = Date.now();
  if (failures.size >= 10_000) {
    for (const [k, v] of failures) {
      if (v.resetAt <= now) failures.delete(k);
    }
    if (failures.size >= 10_000) failures.delete(failures.keys().next().value);
  }
  const existing = failures.get(username);
  const entry = existing && existing.resetAt > now ? existing : { count: 0, resetAt: now + lockWindowMs };
  entry.count += 1;
  failures.set(username, entry);
}

router.post("/login", loginRateLimiter, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = req.body?.password;
  if (!username || typeof password !== "string" || !password) {
    return fail(res, 400, "Isi username dan password.");
  }
  if (lockedOut(username)) {
    return fail(res, 429, "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.");
  }

  const { rows: [user] } = await pool.query("SELECT id, username, display_name, phone, password_hash FROM users WHERE username = $1", [username]);
  if (!(await verifyPassword(password, user?.password_hash))) {
    recordFailure(username);
    return fail(res, 401, "Username atau password salah.");
  }

  failures.delete(username);
  setSessionCookie(res, await createSession(pool, user.id));
  return res.json({ success: true, data: publicUser(user) });
});

router.post("/logout", async (req, res) => {
  const token = readSessionToken(req);
  if (token) await pool.query("DELETE FROM user_sessions WHERE token_hash = $1", [hashToken(token)]);
  clearSessionCookie(res);
  return res.json({ success: true, data: null });
});

const otpTtlMinutes = 10;
const otpMaxAttempts = 5;
const otpResendSeconds = 60;
const otpMaxPerHour = 5;
const forgotReply = "Kalau username itu punya nomor WhatsApp terdaftar, kode OTP sudah dikirim ke sana.";

async function sendOtpViaWhatsapp({ phone, code, username }) {
  const text = `Kode pemulihan akun kasir Toko Indo Telur: ${code}\nBerlaku ${otpTtlMinutes} menit. Jangan berikan kode ini kepada siapa pun.`;
  const result = await sendMetaWhatsappTextReply({ to: phone, text });
  if (result.sent) return;
  if (result.reason === "whatsapp_credentials_not_configured" && process.env.NODE_ENV !== "production") {
    // Development only: WhatsApp is not set up, so the owner reads the code from the backend terminal.
    console.log(`[OTP pengembangan] WhatsApp belum dikonfigurasi. Kode untuk ${username}: ${code}`);
    return;
  }
  console.error("OTP WhatsApp gagal dikirim:", result.reason);
}

let sendOtp = sendOtpViaWhatsapp;
export function setOtpSenderForTest(sender) {
  sendOtp = sender ?? sendOtpViaWhatsapp;
}

router.post("/forgot", forgotRateLimiter, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  if (!username) return fail(res, 400, "Isi username akun.");
  // Same answer whether or not the account exists, so this form cannot be used to discover usernames.
  res.json({ success: true, data: { message: forgotReply, resendAfterSeconds: otpResendSeconds } });

  const { rows: [user] } = await pool.query(`
    SELECT u.id, u.username, u.phone,
      COUNT(r.id) FILTER (WHERE r.created_at > NOW() - INTERVAL '1 hour') AS last_hour,
      MAX(r.created_at) > NOW() - make_interval(secs => $2) AS too_soon
    FROM users u LEFT JOIN password_reset_codes r ON r.user_id = u.id
    WHERE u.username = $1 AND u.phone IS NOT NULL
    GROUP BY u.id
  `, [username, otpResendSeconds]);
  if (!user || user.too_soon || Number(user.last_hour) >= otpMaxPerHour) return;

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE password_reset_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", [user.id]);
    await client.query(
      "INSERT INTO password_reset_codes (user_id, code_hash, expires_at) VALUES ($1, $2, NOW() + make_interval(mins => $3))",
      [user.id, await hashPassword(code), otpTtlMinutes],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("OTP gagal dibuat:", error.message);
    return;
  } finally {
    client.release();
  }
  await sendOtp({ phone: user.phone, code, username: user.username }).catch((error) => console.error("OTP gagal dikirim:", error.message));
});

router.post("/reset", resetRateLimiter, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  const newPassword = req.body?.newPassword;
  if (!username || !/^\d{6}$/.test(code)) return fail(res, 400, "Masukkan kode 6 digit dari WhatsApp.");
  if (!isValidPassword(newPassword)) return fail(res, 400, "Password baru minimal 8 karakter.");
  const invalid = "Kode salah atau sudah kedaluwarsa. Minta kode baru.";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Row lock so two parallel guesses cannot both slip under the attempt limit.
    const { rows: [reset] } = await client.query(`
      SELECT r.id, r.user_id, r.code_hash, r.attempts
      FROM password_reset_codes r JOIN users u ON u.id = r.user_id
      WHERE u.username = $1 AND r.used_at IS NULL AND r.expires_at > NOW()
      ORDER BY r.created_at DESC LIMIT 1
      FOR UPDATE OF r
    `, [username]);
    if (!reset || reset.attempts >= otpMaxAttempts) {
      await client.query("COMMIT");
      return fail(res, 400, invalid);
    }
    if (!(await verifyPassword(code, reset.code_hash))) {
      await client.query("UPDATE password_reset_codes SET attempts = attempts + 1 WHERE id = $1", [reset.id]);
      await client.query("COMMIT");
      return fail(res, 400, invalid);
    }
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [reset.user_id, await hashPassword(newPassword)]);
    await client.query("UPDATE password_reset_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", [reset.user_id]);
    await client.query("DELETE FROM user_sessions WHERE user_id = $1", [reset.user_id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  failures.delete(username);
  return res.json({ success: true, data: null });
});

router.get("/me", requireAuth, (req, res) => res.json({ success: true, data: req.user }));

router.put("/account", requireAuth, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const displayName = normalizeDisplayName(req.body?.displayName);
  if (!username) return fail(res, 400, "Username 3–32 karakter: huruf kecil, angka, titik, atau garis bawah.");
  if (!displayName) return fail(res, 400, "Nama tampilan wajib diisi, maksimal 80 karakter.");
  const changesPhone = Object.hasOwn(req.body, "phone");
  const phone = normalizePhone(req.body.phone);
  if (changesPhone && phone === undefined) return fail(res, 400, "Nomor WhatsApp tidak valid. Contoh: 081234567890.");
  try {
    const { rows: [user] } = await pool.query(`
      UPDATE users SET username = $2, display_name = $3, phone = CASE WHEN $5 THEN $4 ELSE phone END
      WHERE id = $1 RETURNING id, username, display_name, phone
    `, [req.user.id, username, displayName, phone, changesPhone]);
    return res.json({ success: true, data: publicUser(user) });
  } catch (error) {
    if (error.code === "23505") {
      return fail(res, 409, error.constraint === "users_phone_key" ? "Nomor WhatsApp sudah dipakai akun lain." : "Username sudah dipakai akun lain.");
    }
    throw error;
  }
});

router.put("/password", requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!isValidPassword(newPassword)) return fail(res, 400, "Password baru minimal 8 karakter.");
  const { rows: [user] } = await pool.query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
  if (!(await verifyPassword(currentPassword, user.password_hash))) {
    return fail(res, 401, "Password saat ini salah.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [req.user.id, await hashPassword(newPassword)]);
    // Sign out every other device; this one keeps its session.
    await client.query("DELETE FROM user_sessions WHERE user_id = $1 AND token_hash <> $2", [req.user.id, req.sessionTokenHash]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return res.json({ success: true, data: null });
});

router.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === "entity.parse.failed") return fail(res, 400, "Format JSON tidak valid.");
  console.error("Auth error:", error.message);
  return fail(res, 500, "Terjadi kesalahan pada server");
});

export default router;
