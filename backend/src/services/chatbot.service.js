import crypto from "node:crypto";
import { pool } from "../config/database.js";

const DEFAULT_AI_SERVICE_URL = "https://winsencoded-toko-indo-telur-ai.hf.space";
const DEFAULT_AI_TIMEOUT_MS = 20000;
const DEFAULT_GRAPH_API_VERSION = "v21.0";
const WEBHOOK_DEDUP_TTL_MS = 15 * 60 * 1000;
const WEBHOOK_DEDUP_MAX_ENTRIES = 5000;

const processedWebhookMessages = new Map();

const ACTIVE_PRODUCTS_SELECT_SQL = `
  SELECT
    id,
    sku,
    name,
    description,
    price,
    stock,
    unit,
    is_active
  FROM products
  WHERE is_active = TRUE
  ORDER BY name ASC, id ASC
`;

function parseBooleanEnv(rawValue, defaultValue) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return defaultValue;
  }
  const normalized = String(rawValue).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["false", "0", "no", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

const chatbotRuntimeSettings = {
  auto_reply_stock_enabled: parseBooleanEnv(
    process.env.CHATBOT_AUTO_REPLY_STOCK_ENABLED,
    true,
  ),
  updated_at: null,
};

export function getAiServiceConfig() {
  const rawUrl = (process.env.AI_SERVICE_URL || DEFAULT_AI_SERVICE_URL).trim();
  const baseUrl = rawUrl.replace(/\/+$/, "");
  const apiKey = (process.env.AI_SERVICE_API_KEY || "").trim();
  const parsedTimeout = Number(process.env.AI_SERVICE_TIMEOUT_MS || DEFAULT_AI_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0
    ? parsedTimeout
    : DEFAULT_AI_TIMEOUT_MS;

  return {
    baseUrl,
    apiKey,
    apiKeyConfigured: Boolean(apiKey),
    timeoutMs,
    allowAiSampleFallback: parseBooleanEnv(
      process.env.CHATBOT_ALLOW_AI_SAMPLE_FALLBACK,
      true,
    ),
  };
}

export function getWhatsappConfig() {
  const verifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || "").trim();
  const appSecret = (process.env.WHATSAPP_APP_SECRET || "").trim();
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  const graphApiVersion = (
    process.env.WHATSAPP_GRAPH_API_VERSION || DEFAULT_GRAPH_API_VERSION
  ).trim();

  return {
    verifyToken,
    verifyTokenConfigured: Boolean(verifyToken),
    appSecret,
    appSecretConfigured: Boolean(appSecret),
    accessToken,
    phoneNumberId,
    graphApiVersion,
    outboundConfigured: Boolean(accessToken && phoneNumberId),
  };
}

export function timingSafeStringEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function verifyMetaWebhookSignature({ rawBody, signatureHeader, appSecret }) {
  if (!appSecret) {
    return {
      ok: false,
      status: 503,
      reason: "app_secret_not_configured",
      message: "WHATSAPP_APP_SECRET belum dikonfigurasi pada server.",
    };
  }

  if (typeof signatureHeader !== "string" || !signatureHeader.trim()) {
    return {
      ok: false,
      status: 401,
      reason: "signature_missing",
      message: "Header X-Hub-Signature-256 wajib disertakan.",
    };
  }

  const match = /^sha256=([a-fA-F0-9]{64})$/.exec(signatureHeader.trim());
  if (!match) {
    return {
      ok: false,
      status: 401,
      reason: "signature_invalid",
      message: "Signature X-Hub-Signature-256 tidak valid.",
    };
  }

  if (!Buffer.isBuffer(rawBody)) {
    return {
      ok: false,
      status: 400,
      reason: "raw_body_missing",
      message: "Raw request body tidak tersedia untuk verifikasi signature.",
    };
  }

  const expectedDigest = crypto
    .createHmac("sha256", appSecret)
    .update(rawBody)
    .digest();
  const providedDigest = Buffer.from(match[1], "hex");

  if (
    expectedDigest.length !== providedDigest.length
    || !crypto.timingSafeEqual(expectedDigest, providedDigest)
  ) {
    return {
      ok: false,
      status: 401,
      reason: "signature_invalid",
      message: "Signature X-Hub-Signature-256 tidak valid.",
    };
  }

  return { ok: true };
}

function pruneExpiredWebhookMessages(now) {
  for (const [key, entry] of processedWebhookMessages.entries()) {
    if (entry.expiresAt <= now) {
      processedWebhookMessages.delete(key);
    }
  }
}

export function claimWebhookMessage(provider, messageId) {
  if (typeof messageId !== "string" || !messageId.trim()) {
    return { duplicate: false };
  }

  const now = Date.now();
  pruneExpiredWebhookMessages(now);

  const key = `${provider}:${messageId.trim()}`;
  const existing = processedWebhookMessages.get(key);
  if (existing && existing.expiresAt > now) {
    return { duplicate: true };
  }

  if (processedWebhookMessages.size >= WEBHOOK_DEDUP_MAX_ENTRIES) {
    const oldestKey = processedWebhookMessages.keys().next().value;
    if (oldestKey !== undefined) {
      processedWebhookMessages.delete(oldestKey);
    }
  }

  processedWebhookMessages.set(key, {
    status: "processing",
    expiresAt: now + WEBHOOK_DEDUP_TTL_MS,
  });
  return { duplicate: false };
}

export function completeWebhookMessage(provider, messageId) {
  if (typeof messageId !== "string" || !messageId.trim()) {
    return;
  }
  const key = `${provider}:${messageId.trim()}`;
  processedWebhookMessages.set(key, {
    status: "processed",
    expiresAt: Date.now() + WEBHOOK_DEDUP_TTL_MS,
  });
}

export function releaseWebhookMessage(provider, messageId) {
  if (typeof messageId !== "string" || !messageId.trim()) {
    return;
  }
  processedWebhookMessages.delete(`${provider}:${messageId.trim()}`);
}

export function resetProcessedWebhookMessages() {
  processedWebhookMessages.clear();
}

export function getChatbotSettingsState() {
  return {
    auto_reply_stock_enabled: chatbotRuntimeSettings.auto_reply_stock_enabled,
    updated_at: chatbotRuntimeSettings.updated_at,
  };
}

export function setChatbotSettingsState({ auto_reply_stock_enabled }) {
  chatbotRuntimeSettings.auto_reply_stock_enabled = auto_reply_stock_enabled;
  chatbotRuntimeSettings.updated_at = new Date().toISOString();
  return getChatbotSettingsState();
}

export function resetChatbotSettingsState(defaultEnabled = true) {
  chatbotRuntimeSettings.auto_reply_stock_enabled = defaultEnabled;
  chatbotRuntimeSettings.updated_at = null;
  return getChatbotSettingsState();
}

/**
 * Strictly READ-ONLY query to PostgreSQL active products (BR-08).
 * Never mutates products, stock, or stock_movements.
 */
export async function fetchActiveProductsReadOnly(dbPool = pool) {
  const result = await dbPool.query(ACTIVE_PRODUCTS_SELECT_SQL);
  return result.rows.map((row) => ({
    id: row.id,
    sku: row.sku ?? null,
    name: row.name,
    description: row.description ?? null,
    price: row.price,
    stock: row.stock,
    unit: row.unit ?? "pcs",
    is_active: Boolean(row.is_active),
  }));
}

async function fetchJsonWithTimeout(
  url,
  { method = "GET", headers = {}, body, timeoutMs, serviceLabel = "Layanan AI" },
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const rawText = await response.text();
    let parsedBody = null;
    if (rawText) {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        parsedBody = { raw: rawText };
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      body: parsedBody,
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      const timeoutError = new Error(`${serviceLabel} melebihi batas waktu respons.`);
      timeoutError.code = serviceLabel === "Layanan AI" ? "AI_TIMEOUT" : "EXTERNAL_TIMEOUT";
      throw timeoutError;
    }
    const networkError = new Error(`${serviceLabel} sedang tidak dapat dihubungi.`);
    networkError.code = serviceLabel === "Layanan AI" ? "AI_UNREACHABLE" : "EXTERNAL_UNREACHABLE";
    throw networkError;
  } finally {
    clearTimeout(timer);
  }
}

function buildAiHeaders(apiKey, hasJsonBody = false) {
  const headers = {};
  if (hasJsonBody) {
    headers["Content-Type"] = "application/json";
  }
  if (apiKey) {
    headers["X-API-Key"] = apiKey;
  }
  return headers;
}

export async function checkAiServiceHealth() {
  const config = getAiServiceConfig();
  return fetchJsonWithTimeout(`${config.baseUrl}/ai/health`, {
    method: "GET",
    headers: buildAiHeaders(config.apiKey, false),
    timeoutMs: config.timeoutMs,
  });
}

export async function requestPredictIntent(message) {
  const config = getAiServiceConfig();
  return fetchJsonWithTimeout(`${config.baseUrl}/ai/predict-intent`, {
    method: "POST",
    headers: buildAiHeaders(config.apiKey, true),
    body: { message },
    timeoutMs: config.timeoutMs,
  });
}

export function buildBackendEmergencyFallbackReply() {
  return (
    "Mohon maaf, asisten otomatis Toko Indo Telur sedang mengalami gangguan koneksi sementara. "
    + "Pesan Anda sudah kami terima dan pemilik toko akan segera membalas secara manual."
  );
}

export async function requestChatbotRespond({
  message,
  senderId = null,
  channel = "simulator",
  products = undefined,
  useGenerative = true,
  autoReplyStockEnabled = undefined,
  simulateFailure = false,
  dbPool = pool,
}) {
  const config = getAiServiceConfig();
  const effectiveStockAutoReply =
    typeof autoReplyStockEnabled === "boolean"
      ? autoReplyStockEnabled
      : chatbotRuntimeSettings.auto_reply_stock_enabled;

  let resolvedProducts = products;
  let catalogSource = "request_payload";

  if (resolvedProducts === undefined || resolvedProducts === null) {
    try {
      resolvedProducts = await fetchActiveProductsReadOnly(dbPool);
      catalogSource = "postgres_readonly";
    } catch (error) {
      console.warn(
        "Read-only PostgreSQL product lookup unavailable for chatbot:",
        error.message,
      );
      if (config.allowAiSampleFallback) {
        resolvedProducts = null;
        catalogSource = "ai_service_fallback";
      } else {
        resolvedProducts = [];
        catalogSource = "unavailable";
      }
    }
  }

  const aiPayload = {
    message,
    sender_id: senderId,
    channel,
    products: resolvedProducts,
    use_generative: useGenerative,
    auto_reply_stock_enabled: effectiveStockAutoReply,
    simulate_failure: simulateFailure,
  };

  try {
    const aiResponse = await fetchJsonWithTimeout(
      `${config.baseUrl}/ai/chatbot/respond`,
      {
        method: "POST",
        headers: buildAiHeaders(config.apiKey, true),
        body: aiPayload,
        timeoutMs: config.timeoutMs,
      },
    );

    if (aiResponse.ok && aiResponse.body?.success && aiResponse.body?.data) {
      return {
        status: 200,
        degraded: false,
        data: {
          ...aiResponse.body.data,
          backend_catalog_source: catalogSource,
        },
      };
    }

    if (aiResponse.status === 400 || aiResponse.status === 422) {
      const errorMessage =
        aiResponse.body?.message
        || aiResponse.body?.detail?.[0]?.msg
        || "Input pesan tidak valid.";
      return {
        status: aiResponse.status,
        degraded: false,
        errorMessage,
      };
    }

    return {
      status: 200,
      degraded: true,
      data: {
        sender_id: senderId,
        channel,
        original_message: message,
        intent: "lainnya",
        confidence: 0,
        reply: buildBackendEmergencyFallbackReply(),
        source: "backend_fallback",
        fallback_used: true,
        fallback_reason: `ai_service_http_${aiResponse.status}`,
        query_status: "not_applicable",
        matched_product: null,
        auto_reply_stock_enabled: effectiveStockAutoReply,
        disclaimer_included: false,
        backend_catalog_source: catalogSource,
      },
    };
  } catch (error) {
    console.error("AI service call failed:", error.code || error.message);
    return {
      status: 200,
      degraded: true,
      data: {
        sender_id: senderId,
        channel,
        original_message: message,
        intent: "lainnya",
        confidence: 0,
        reply: buildBackendEmergencyFallbackReply(),
        source: "backend_fallback",
        fallback_used: true,
        fallback_reason: error.code || "ai_service_unavailable",
        query_status: "not_applicable",
        matched_product: null,
        auto_reply_stock_enabled: effectiveStockAutoReply,
        disclaimer_included: false,
        backend_catalog_source: catalogSource,
      },
    };
  }
}

/**
 * Extract incoming customer chat message from:
 * 1) Meta WhatsApp Cloud API webhook payload
 * 2) Twilio WhatsApp webhook payload (Body / From)
 * 3) Direct simulator JSON payload (message / sender_id)
 */
export function parseIncomingWebhookPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { kind: "invalid", error: "Body webhook harus berupa objek JSON." };
  }

  // 1. Meta WhatsApp Cloud API format
  if (body.object === "whatsapp_business_account") {
    if (!Array.isArray(body.entry)) {
      return {
        kind: "invalid",
        error: "Payload Meta WhatsApp tidak valid: entry harus berupa array.",
      };
    }

    const value = body.entry?.[0]?.changes?.[0]?.value;
    const messages = value?.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      // Status updates (sent/delivered/read) should be acknowledged cleanly
      return { kind: "ignored_event", reason: "no_user_messages" };
    }

    const firstMsg = messages[0];
    if (firstMsg.type !== "text" || typeof firstMsg.text?.body !== "string") {
      return { kind: "ignored_event", reason: `unsupported_message_type:${firstMsg.type || "unknown"}` };
    }

    return {
      kind: "message",
      provider: "meta_whatsapp",
      channel: "whatsapp_test",
      senderId: String(firstMsg.from || "wa-test-user"),
      messageId: firstMsg.id || null,
      message: firstMsg.text.body,
    };
  }

  // 2. Twilio WhatsApp Sandbox format
  if (
    (typeof body.MessageStatus === "string" || typeof body.SmsStatus === "string")
    && body.Body === undefined
  ) {
    return { kind: "ignored_event", reason: "twilio_status_event" };
  }

  if (typeof body.Body === "string") {
    if (body.Body === "" && Number(body.NumMedia) > 0) {
      return { kind: "ignored_event", reason: "unsupported_message_type:media" };
    }

    return {
      kind: "message",
      provider: "twilio_whatsapp",
      channel: "whatsapp_test",
      senderId: String(body.From || "twilio-test-user"),
      messageId: body.MessageSid || null,
      message: body.Body,
    };
  }

  // 3. Direct simulator payload (Risiko #7 fallback)
  if (typeof body.message === "string") {
    return {
      kind: "message",
      provider: "simulator",
      channel: typeof body.channel === "string" && body.channel.trim()
        ? body.channel.trim()
        : "simulator",
      senderId: typeof body.sender_id === "string" && body.sender_id.trim()
        ? body.sender_id.trim()
        : "simulator-user",
      messageId: null,
      message: body.message,
      products: Array.isArray(body.products) ? body.products : undefined,
      useGenerative: typeof body.use_generative === "boolean" ? body.use_generative : true,
      autoReplyStockEnabled:
        typeof body.auto_reply_stock_enabled === "boolean"
          ? body.auto_reply_stock_enabled
          : undefined,
      simulateFailure: Boolean(body.simulate_failure),
    };
  }

  return {
    kind: "invalid",
    error: "Format payload webhook tidak dikenali. Gunakan format Meta WhatsApp, Twilio, atau simulator ({ message }).",
  };
}

export async function sendMetaWhatsappTextReply({
  to,
  text,
  graphBaseUrl = "https://graph.facebook.com",
}) {
  const wa = getWhatsappConfig();
  if (!wa.outboundConfigured) {
    return {
      sent: false,
      delivery_mode: "simulator",
      reason: "whatsapp_credentials_not_configured",
    };
  }

  const base = graphBaseUrl.replace(/\/+$/, "");
  const endpoint = `${base}/${wa.graphApiVersion}/${wa.phoneNumberId}/messages`;
  try {
    const response = await fetchJsonWithTimeout(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${wa.accessToken}`,
      },
      body: {
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body: text },
      },
      timeoutMs: 10000,
      serviceLabel: "WhatsApp Cloud API",
    });

    if (!response.ok) {
      console.error(`WhatsApp Cloud API outbound error: HTTP ${response.status}`);
    }

    return {
      sent: response.ok,
      delivery_mode: "whatsapp_cloud_api",
      http_status: response.status,
      ...(response.ok ? {} : { reason: "whatsapp_api_error" }),
    };
  } catch (error) {
    console.error("WhatsApp Cloud API outbound send error:", error.code || "whatsapp_send_failed");
    return {
      sent: false,
      delivery_mode: "whatsapp_cloud_api",
      reason: error.code || "whatsapp_send_failed",
    };
  }
}
