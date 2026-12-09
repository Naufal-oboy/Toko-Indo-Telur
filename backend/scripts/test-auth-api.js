import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const admin = new pg.Pool({
  host: process.env.PGHOST || "localhost",
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
});
const schema = "auth_test_" + randomUUID().replaceAll("-", "");
let pool;
let server;
let schemaCreated = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  process.env.PGOPTIONS = "-c search_path=" + schema;
  ({ pool } = await import("../src/config/database.js"));
  const migrations = new URL("../src/database/migrations/", import.meta.url);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, migrations), "utf8"));
  }
  const { hashPassword } = await import("../src/auth.js");
  await pool.query("INSERT INTO users (username, display_name, password_hash) VALUES ('ibu', 'Ibu Uji', $1)", [await hashPassword("rahasia-lama")]);

  const { app } = await import("../src/server.js");
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;

  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return {
      status: response.status,
      body: await response.json(),
      cookie: response.headers.get("set-cookie")?.split(";")[0],
      rawSetCookie: response.headers.get("set-cookie") || "",
    };
  }

  assert.equal((await call("/api/dashboard")).status, 401, "dashboard must require a session");
  assert.equal((await call("/api/dashboard/restore", { method: "POST", body: {} })).status, 401);
  assert.equal((await call("/api/products", { method: "POST", body: { name: "x", price: 1 } })).status, 401);
  assert.equal((await call("/api/products")).status, 200, "AI service keeps read-only catalog access");
  assert.equal((await call("/api/auth/me")).status, 401);
  assert.equal((await call("/api/dashboard", { cookie: "indo_telur_session=forged" })).status, 401);

  assert.equal((await call("/api/auth/login", { method: "POST", body: { username: "ibu", password: "salah" } })).status, 401);
  assert.equal((await call("/api/auth/login", { method: "POST", body: { username: "tidak.ada", password: "x" } })).status, 401);
  const login = await call("/api/auth/login", { method: "POST", body: { username: " IBU ", password: "rahasia-lama" } });
  assert.equal(login.status, 200);
  assert.deepEqual({ ...login.body.data, id: undefined }, { id: undefined, username: "ibu", displayName: "Ibu Uji", phone: null });
  assert.match(login.cookie, /^indo_telur_session=/);
  assert.match(login.rawSetCookie, /HttpOnly/i);
  assert.match(login.rawSetCookie, /SameSite=Lax/i);
  assert.match(login.rawSetCookie, /Path=\/api/i);
  const { rows: [stored] } = await pool.query("SELECT token_hash FROM user_sessions");
  assert.notEqual(stored.token_hash, login.cookie.split("=")[1], "only the token hash is stored");

  const session = login.cookie;
  assert.equal((await call("/api/dashboard", { cookie: session })).status, 200);
  assert.equal((await call("/api/auth/me", { cookie: session })).body.data.username, "ibu");

  await pool.query("INSERT INTO users (username, display_name, password_hash) VALUES ('kasir', 'Kasir', 'scrypt$x$y')");
  assert.equal((await call("/api/auth/account", { method: "PUT", cookie: session, body: { username: "kasir", displayName: "Ibu" } })).status, 409);
  assert.equal((await call("/api/auth/account", { method: "PUT", cookie: session, body: { username: "a", displayName: "Ibu" } })).status, 400);
  const renamed = await call("/api/auth/account", { method: "PUT", cookie: session, body: { username: "nasikah", displayName: "Ibu Nasikah" } });
  assert.deepEqual([renamed.status, renamed.body.data.username, renamed.body.data.displayName], [200, "nasikah", "Ibu Nasikah"]);

  const otherDevice = (await call("/api/auth/login", { method: "POST", body: { username: "nasikah", password: "rahasia-lama" } })).cookie;
  assert.equal((await call("/api/auth/password", { method: "PUT", cookie: session, body: { currentPassword: "salah", newPassword: "rahasia-baru" } })).status, 401);
  assert.equal((await call("/api/auth/password", { method: "PUT", cookie: session, body: { currentPassword: "rahasia-lama", newPassword: "pendek" } })).status, 400);
  assert.equal((await call("/api/auth/password", { method: "PUT", cookie: session, body: { currentPassword: "rahasia-lama", newPassword: "rahasia-baru" } })).status, 200);
  assert.equal((await call("/api/dashboard", { cookie: session })).status, 200, "this device stays signed in");
  assert.equal((await call("/api/dashboard", { cookie: otherDevice })).status, 401, "other devices are signed out");
  assert.equal((await call("/api/auth/login", { method: "POST", body: { username: "nasikah", password: "rahasia-lama" } })).status, 401);

  await pool.query("UPDATE user_sessions SET expires_at = NOW() - INTERVAL '1 second'");
  assert.equal((await call("/api/dashboard", { cookie: session })).status, 401, "expired sessions are rejected");

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await call("/api/auth/login", { method: "POST", body: { username: "nasikah", password: "tebak-" + attempt } });
  }
  assert.equal((await call("/api/auth/login", { method: "POST", body: { username: "nasikah", password: "rahasia-baru" } })).status, 429, "locked after 5 failures");

  await pool.query("INSERT INTO users (username, display_name, password_hash) VALUES ('keluar', 'Keluar', $1)", [await hashPassword("rahasia-keluar")]);
  const leaving = (await call("/api/auth/login", { method: "POST", body: { username: "keluar", password: "rahasia-keluar" } })).cookie;
  assert.equal((await call("/api/auth/logout", { method: "POST", cookie: leaving })).status, 200);
  assert.equal((await call("/api/dashboard", { cookie: leaving })).status, 401, "logout ends the session");

  // Forgot password via WhatsApp OTP; the sender is stubbed so no message leaves the test.
  const { setOtpSenderForTest } = await import("../src/routes/auth.routes.js");
  let sentOtp = null;
  setOtpSenderForTest(async (otp) => { sentOtp = otp; });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
  await pool.query("INSERT INTO users (username, display_name, password_hash) VALUES ('lupa', 'Lupa', $1)", [await hashPassword("rahasia-awal")]);
  const lupaSession = (await call("/api/auth/login", { method: "POST", body: { username: "lupa", password: "rahasia-awal" } })).cookie;
  const account = { username: "lupa", displayName: "Lupa" };
  assert.equal((await call("/api/auth/account", { method: "PUT", cookie: lupaSession, body: { ...account, phone: "12345" } })).status, 400);
  const withPhone = await call("/api/auth/account", { method: "PUT", cookie: lupaSession, body: { ...account, phone: "0812-3456-7890" } });
  assert.equal(withPhone.body.data.phone, "6281234567890", "local 08… numbers are stored as 62…");
  assert.equal((await call("/api/auth/account", { method: "PUT", cookie: lupaSession, body: account })).body.data.phone, "6281234567890", "omitting phone keeps it");

  const unknown = await call("/api/auth/forgot", { method: "POST", body: { username: "tidak.ada" } });
  await settle();
  assert.equal(unknown.status, 200);
  assert.equal(sentOtp, null, "no code for unknown users");
  const forgot = await call("/api/auth/forgot", { method: "POST", body: { username: "lupa" } });
  await settle();
  assert.equal(forgot.body.data.message, unknown.body.data.message, "same reply, so usernames cannot be probed");
  assert.equal(sentOtp.phone, "6281234567890");
  assert.match(sentOtp.code, /^\d{6}$/);
  const { rows: [storedCode] } = await pool.query("SELECT code_hash FROM password_reset_codes");
  assert.ok(!storedCode.code_hash.includes(sentOtp.code), "only a hash of the code is stored");
  const firstCode = sentOtp.code;
  sentOtp = null;
  await call("/api/auth/forgot", { method: "POST", body: { username: "lupa" } });
  await settle();
  assert.equal(sentOtp, null, "a second request within 60 seconds sends nothing");

  const wrongCode = firstCode === "000000" ? "111111" : "000000";
  assert.equal((await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: wrongCode, newPassword: "rahasia-pulih" } })).status, 400);
  assert.equal((await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: firstCode, newPassword: "pendek" } })).status, 400);
  assert.equal((await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: firstCode, newPassword: "rahasia-pulih" } })).status, 200);
  assert.equal((await call("/api/dashboard", { cookie: lupaSession })).status, 401, "reset signs out every device");
  assert.equal((await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: firstCode, newPassword: "rahasia-lagi" } })).status, 400, "codes are single use");
  assert.equal((await call("/api/auth/login", { method: "POST", body: { username: "lupa", password: "rahasia-pulih" } })).status, 200);

  await pool.query("UPDATE password_reset_codes SET created_at = created_at - INTERVAL '2 minutes'");
  await call("/api/auth/forgot", { method: "POST", body: { username: "lupa" } });
  await settle();
  const guessed = sentOtp.code;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const guess = String((Number(guessed) + attempt + 1) % 1_000_000).padStart(6, "0");
    await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: guess, newPassword: "rahasia-tebak" } });
  }
  assert.equal((await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: guessed, newPassword: "rahasia-tebak" } })).status, 400, "code dies after 5 wrong guesses");

  await pool.query("UPDATE password_reset_codes SET created_at = created_at - INTERVAL '2 minutes'");
  sentOtp = null;
  await call("/api/auth/forgot", { method: "POST", body: { username: "lupa" } });
  await settle();
  await pool.query("UPDATE password_reset_codes SET expires_at = NOW() - INTERVAL '1 second' WHERE used_at IS NULL");
  assert.equal((await call("/api/auth/reset", { method: "POST", body: { username: "lupa", code: sentOtp.code, newPassword: "rahasia-basi" } })).status, 400, "expired codes are rejected");

  const other = await call("/api/auth/login", { method: "POST", body: { username: "keluar", password: "rahasia-keluar" } });
  assert.equal(other.status, 200);
  assert.equal((await call("/api/auth/account", { method: "PUT", cookie: other.cookie, body: { username: "keluar", displayName: "Keluar", phone: "+62 812 3456 7890" } })).status, 409, "one number per account");

  console.log("OK: login, sesi, proteksi dashboard/produk, ubah akun, ganti password, kedaluwarsa, batas percobaan, logout, dan lupa password via OTP WhatsApp.");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (pool) await pool.end();
  if (schemaCreated) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
}
