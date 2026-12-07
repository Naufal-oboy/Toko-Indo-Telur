// Usage: npm run user:create -- <username> "<Nama tampilan>"
// Creates a login account, or resets the password of an existing one.
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { hashPassword, isValidPassword, normalizeDisplayName, normalizeUsername } from "../src/auth.js";
import { pool } from "../src/config/database.js";

const [rawUsername, ...nameParts] = process.argv.slice(2);
const username = normalizeUsername(rawUsername);
const displayName = normalizeDisplayName(nameParts.join(" ") || rawUsername || "");

try {
  if (!username || !displayName) {
    throw new Error('Pakai: npm run user:create -- <username> "<Nama tampilan>". Username 3–32 karakter: huruf kecil, angka, titik, atau garis bawah.');
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const password = await prompt.question("Password baru (min. 8 karakter): ");
  prompt.close();
  if (!isValidPassword(password)) throw new Error("Password minimal 8 karakter.");

  const { rows: [user] } = await pool.query(`
    INSERT INTO users (username, display_name, password_hash) VALUES ($1, $2, $3)
    ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash
    RETURNING (xmax = 0) AS created
  `, [username, displayName, await hashPassword(password)]);
  if (!user.created) await pool.query("DELETE FROM user_sessions WHERE user_id = (SELECT id FROM users WHERE username = $1)", [username]);
  console.log(user.created ? `Akun ${username} dibuat.` : `Password akun ${username} diganti; semua sesi lamanya dikeluarkan.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
