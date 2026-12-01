import "dotenv/config";
import assert from "node:assert/strict";
import http from "node:http";
import { pool } from "../src/config/database.js";
import { resetChatbotSettingsState } from "../src/services/chatbot.service.js";

const useLiveAi = process.argv.includes("--live");
const sampleProducts = [
  {
    id: 1,
    sku: "TLR-RAK30",
    name: "Telur Ayam Ras 1 Rak",
    description: "Telur ayam ras segar isi 30 butir per rak",
    price: "58000.00",
    stock: "24.000",
    unit: "rak",
    is_active: true,
  },
  {
    id: 2,
    sku: "GUL-1KG",
    name: "Gula Pasir 1 kg",
    description: "Gula pasir putih kemasan 1 kg",
    price: "17500.00",
    stock: "40.000",
    unit: "kg",
    is_active: true,
  },
];

function startMockAiServer() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString("utf-8");
    const body = rawBody ? JSON.parse(rawBody) : {};

    res.setHeader("Content-Type", "application/json");

    if (req.method === "GET" && req.url === "/ai/health") {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          success: true,
          message: "Mock AI Service OK",
          data: {
            status: "ok",
            model_loaded: true,
            model_name: "tfidf_linear_svc",
            gemini_configured: true,
          },
        }),
      );
      return;
    }

    if (req.method === "POST" && req.url === "/ai/predict-intent") {
      const msg = String(body.message || "").toLowerCase();
      const intent = msg.includes("harga")
        ? "cek_harga"
        : msg.includes("stok") || msg.includes("telor") || msg.includes("telur")
          ? "cek_stok"
          : msg.includes("pesan")
            ? "format_pesanan"
            : msg.includes("halo")
              ? "sapaan"
              : "lainnya";
      res.writeHead(200);
      res.end(
        JSON.stringify({
          success: true,
          message: "Prediksi intent berhasil",
          data: {
            original_message: body.message,
            normalized_message: msg.replace("telor", "telur"),
            intent,
            confidence: 0.95,
            scores: { [intent]: 0.95 },
          },
        }),
      );
      return;
    }

    if (req.method === "POST" && req.url === "/ai/chatbot/respond") {
      const msg = String(body.message || "").toLowerCase();
      if (msg.includes("stok") && body.auto_reply_stock_enabled === false) {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            success: true,
            message: "Respons chatbot berhasil dibuat",
            data: {
              intent: "cek_stok",
              confidence: 0.96,
              reply: "Mohon maaf, fitur jawaban stok otomatis sedang dinonaktifkan sementara. Pemilik toko akan membalas secara manual.",
              source: "fallback_rule",
              fallback_used: false,
              fallback_reason: "auto_reply_stock_disabled",
              query_status: "not_applicable",
              matched_product: null,
              auto_reply_stock_enabled: false,
              disclaimer_included: false,
            },
          }),
        );
        return;
      }

      if (msg.includes("gula")) {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            success: true,
            message: "Respons chatbot berhasil dibuat",
            data: {
              intent: "cek_harga",
              confidence: 0.96,
              reply: "Harga Gula Pasir 1 kg saat ini Rp17.500/kg dengan status stok tersedia (perkiraan, mohon konfirmasi pemilik).",
              source: body.simulate_failure ? "fallback_rule" : "gemini",
              fallback_used: Boolean(body.simulate_failure),
              fallback_reason: body.simulate_failure ? "simulated_failure" : null,
              query_status: "matched",
              matched_product: {
                id: 2,
                sku: "GUL-1KG",
                name: "Gula Pasir 1 kg",
                formatted_price: "Rp17.500",
                stock_status: "tersedia",
              },
              auto_reply_stock_enabled: Boolean(body.auto_reply_stock_enabled),
              disclaimer_included: true,
            },
          }),
        );
        return;
      }

      if (msg.includes("halo")) {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            success: true,
            message: "Respons chatbot berhasil dibuat",
            data: {
              intent: "sapaan",
              confidence: 0.94,
              reply: "Halo! Selamat datang di Toko Indo Telur.",
              source: "gemini",
              fallback_used: false,
              fallback_reason: null,
              query_status: "not_applicable",
              matched_product: null,
              auto_reply_stock_enabled: Boolean(body.auto_reply_stock_enabled),
              disclaimer_included: false,
            },
          }),
        );
        return;
      }

      res.writeHead(200);
      res.end(
        JSON.stringify({
          success: true,
          message: "Respons chatbot berhasil dibuat",
          data: {
            intent: msg.includes("pesan") ? "format_pesanan" : "cek_stok",
            confidence: 0.92,
            reply: msg.includes("pesan")
              ? "Format pemesanan: Nama/Toko, Daftar Barang & Jumlah, Alamat Pengantaran."
              : "Stok Telur Ayam Ras 1 Rak berstatus tersedia (perkiraan 24 rak).",
            source: "gemini",
            fallback_used: false,
            fallback_reason: null,
            query_status: msg.includes("pesan") ? "not_applicable" : "matched",
            matched_product: null,
            auto_reply_stock_enabled: Boolean(body.auto_reply_stock_enabled),
            disclaimer_included: !msg.includes("pesan"),
          },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ success: false, message: "Not found" }));
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

let mockAi;
const originalAiUrl = process.env.AI_SERVICE_URL;
const originalVerifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
const originalAccessToken = process.env.WHATSAPP_ACCESS_TOKEN;

if (!useLiveAi) {
  mockAi = await startMockAiServer();
  process.env.AI_SERVICE_URL = mockAi.url;
} else {
  process.env.AI_SERVICE_URL =
    process.env.AI_SERVICE_URL || "https://winsencoded-toko-indo-telur-ai.hf.space";
}

process.env.WHATSAPP_VERIFY_TOKEN = "test-wa-verify-token";
process.env.WHATSAPP_ACCESS_TOKEN = "";
resetChatbotSettingsState(true);

const { app } = await import("../src/server.js");
const server = await new Promise((resolve) => {
  const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
});
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

async function request(method, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, text, body: json };
}

try {
  console.log(`Testing Express chatbot routes against ${useLiveAi ? "LIVE" : "MOCK"} AI (${process.env.AI_SERVICE_URL})...`);

  // 1. Health check
  const health = await request("GET", "/api/chatbot/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.success, true);
  assert.equal(health.body.data.ai_service_reachable, true);
  console.log("OK: GET /api/chatbot/health");

  // 2. Settings GET/PUT (Risiko #3)
  const badSetting = await request("PUT", "/api/chatbot/settings", {
    auto_reply_stock_enabled: "bukan-boolean",
  });
  assert.equal(badSetting.status, 400);
  assert.equal(badSetting.body.success, false);

  const disableStock = await request("PUT", "/api/chatbot/settings", {
    auto_reply_stock_enabled: false,
  });
  assert.equal(disableStock.status, 200);
  assert.equal(disableStock.body.data.auto_reply_stock_enabled, false);

  const stockWhenDisabled = await request("POST", "/api/chatbot/respond", {
    message: "stok telur ada?",
    products: sampleProducts,
  });
  assert.equal(stockWhenDisabled.status, 200);
  assert.equal(stockWhenDisabled.body.data.auto_reply_stock_enabled, false);
  assert.equal(stockWhenDisabled.body.data.fallback_reason, "auto_reply_stock_disabled");
  console.log("OK: PUT /api/chatbot/settings + Risiko #3 stock auto-reply disabled");

  // Re-enable stock auto-reply
  await request("PUT", "/api/chatbot/settings", { auto_reply_stock_enabled: true });

  // 3. Predict intent valid & invalid (TC-10 through backend)
  const invalidIntent = await request("POST", "/api/chatbot/predict-intent", { message: "   " });
  assert.equal(invalidIntent.status, 400);
  assert.equal(invalidIntent.body.success, false);

  const validIntent = await request("POST", "/api/chatbot/predict-intent", {
    message: "stok telor ada?",
  });
  assert.equal(validIntent.status, 200);
  assert.equal(validIntent.body.data.intent, "cek_stok");
  console.log("OK: POST /api/chatbot/predict-intent (valid + invalid)");

  // 4. Respond chatbot scenarios (TC-07, TC-08, TC-10)
  const invalidRespond = await request("POST", "/api/chatbot/respond", { message: "" });
  assert.equal(invalidRespond.status, 400);

  const priceRes = await request("POST", "/api/chatbot/respond", {
    message: "harga gulaa berapa?",
    products: sampleProducts,
  });
  assert.equal(priceRes.status, 200);
  assert.equal(priceRes.body.data.intent, "cek_harga");
  assert.ok(priceRes.body.data.reply.includes("17.500"));

  const simFailRes = await request("POST", "/api/chatbot/respond", {
    message: "harga gula berapa?",
    products: sampleProducts,
    simulate_failure: true,
  });
  assert.equal(simFailRes.status, 200);
  assert.equal(simFailRes.body.data.source, "fallback_rule");
  assert.equal(simFailRes.body.data.fallback_used, true);
  console.log("OK: POST /api/chatbot/respond (TC-07, TC-08, TC-10)");

  // 5. WhatsApp Webhook GET verify & POST Meta + simulator (Risiko #7)
  const badVerify = await request(
    "GET",
    "/api/chatbot/webhook?hub.mode=subscribe&hub.verify_token=salah&hub.challenge=12345",
  );
  assert.equal(badVerify.status, 403);

  const okVerify = await request(
    "GET",
    "/api/chatbot/webhook?hub.mode=subscribe&hub.verify_token=test-wa-verify-token&hub.challenge=CHALLENGE_OK",
  );
  assert.equal(okVerify.status, 200);
  assert.equal(okVerify.text, "CHALLENGE_OK");

  const metaWebhook = await request("POST", "/api/chatbot/webhook", {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: "wamid.test-001",
                  from: "6280000000001",
                  type: "text",
                  text: { body: "halo" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(metaWebhook.status, 200);
  assert.equal(metaWebhook.body.data.provider, "meta_whatsapp");
  assert.equal(metaWebhook.body.data.delivery.delivery_mode, "simulator");
  assert.equal(metaWebhook.body.data.chatbot.intent, "sapaan");

  const simWebhook = await request("POST", "/api/chatbot/webhook", {
    message: "mau pesan",
    sender_id: "sim-01",
    products: sampleProducts,
  });
  assert.equal(simWebhook.status, 200);
  assert.equal(simWebhook.body.data.provider, "simulator");
  assert.equal(simWebhook.body.data.chatbot.intent, "format_pesanan");
  console.log("OK: GET & POST /api/chatbot/webhook (Meta Cloud API + simulator)");

  // 6. Backend emergency fallback when AI service is unreachable (TC-10)
  if (!useLiveAi) {
    process.env.AI_SERVICE_URL = "http://127.0.0.1:1";
    const downRes = await request("POST", "/api/chatbot/respond", {
      message: "halo",
      products: sampleProducts,
    });
    assert.equal(downRes.status, 200);
    assert.equal(downRes.body.data.source, "backend_fallback");
    assert.equal(downRes.body.data.fallback_used, true);
    console.log("OK: Backend emergency fallback when AI service unreachable");
  }

  console.log("ALL CHATBOT BACKEND INTEGRATION TESTS PASSED!");
} finally {
  if (originalAiUrl === undefined) {
    delete process.env.AI_SERVICE_URL;
  } else {
    process.env.AI_SERVICE_URL = originalAiUrl;
  }
  if (originalVerifyToken === undefined) {
    delete process.env.WHATSAPP_VERIFY_TOKEN;
  } else {
    process.env.WHATSAPP_VERIFY_TOKEN = originalVerifyToken;
  }
  if (originalAccessToken === undefined) {
    delete process.env.WHATSAPP_ACCESS_TOKEN;
  } else {
    process.env.WHATSAPP_ACCESS_TOKEN = originalAccessToken;
  }
  await new Promise((resolve) => server.close(resolve));
  if (mockAi) {
    await new Promise((resolve) => mockAi.server.close(resolve));
  }
  await pool.end();
}
