import {
  checkAiServiceHealth,
  claimWebhookMessage,
  completeWebhookMessage,
  getAiServiceConfig,
  getChatbotSettingsState,
  getWhatsappConfig,
  parseIncomingWebhookPayload,
  releaseWebhookMessage,
  requestChatbotRespond,
  requestPredictIntent,
  sendMetaWhatsappTextReply,
  setChatbotSettingsState,
  timingSafeStringEqual,
  verifyMetaWebhookSignature,
} from "../services/chatbot.service.js";

function validateNonEmptyMessage(rawMessage) {
  if (typeof rawMessage !== "string") {
    return { error: "Pesan wajib berupa teks." };
  }
  const trimmed = rawMessage.trim();
  if (trimmed.length === 0) {
    return { error: "Pesan tidak boleh kosong atau hanya spasi." };
  }
  if (rawMessage.length > 2000) {
    return { error: "Pesan maksimal 2000 karakter." };
  }
  return { value: rawMessage };
}

export async function getChatbotHealth(req, res) {
  const aiConfig = getAiServiceConfig();
  const waConfig = getWhatsappConfig();
  const settings = getChatbotSettingsState();

  try {
    const aiHealth = await checkAiServiceHealth();
    return res.status(200).json({
      success: true,
      message: "Status integrasi chatbot backend berhasil diambil",
      data: {
        backend_status: "ok",
        ai_service_reachable: aiHealth.ok,
        ai_service_http_status: aiHealth.status,
        ai_service_api_key_configured: aiConfig.apiKeyConfigured,
        whatsapp_verify_token_configured: waConfig.verifyTokenConfigured,
        whatsapp_app_secret_configured: waConfig.appSecretConfigured,
        whatsapp_outbound_configured: waConfig.outboundConfigured,
        auto_reply_stock_enabled: settings.auto_reply_stock_enabled,
        ai_health: aiHealth.ok ? aiHealth.body?.data ?? null : null,
      },
    });
  } catch (error) {
    return res.status(200).json({
      success: true,
      message: "Backend chatbot berjalan, namun layanan AI sedang tidak dapat dihubungi",
      data: {
        backend_status: "ok",
        ai_service_reachable: false,
        ai_service_error: error.code || "AI_UNREACHABLE",
        ai_service_api_key_configured: aiConfig.apiKeyConfigured,
        whatsapp_verify_token_configured: waConfig.verifyTokenConfigured,
        whatsapp_app_secret_configured: waConfig.appSecretConfigured,
        whatsapp_outbound_configured: waConfig.outboundConfigured,
        auto_reply_stock_enabled: settings.auto_reply_stock_enabled,
        ai_health: null,
      },
    });
  }
}

export function getChatbotSettings(req, res) {
  return res.status(200).json({
    success: true,
    message: "Pengaturan chatbot berhasil diambil",
    data: getChatbotSettingsState(),
  });
}

export function updateChatbotSettings(req, res) {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: "Body request harus berupa objek JSON.",
    });
  }

  if (typeof body.auto_reply_stock_enabled !== "boolean") {
    return res.status(400).json({
      success: false,
      message: "auto_reply_stock_enabled wajib berupa boolean (true/false).",
    });
  }

  const updated = setChatbotSettingsState({
    auto_reply_stock_enabled: body.auto_reply_stock_enabled,
  });

  return res.status(200).json({
    success: true,
    message: updated.auto_reply_stock_enabled
      ? "Jawaban stok otomatis chatbot diaktifkan"
      : "Jawaban stok otomatis chatbot dinonaktifkan",
    data: updated,
  });
}

export async function predictChatbotIntent(req, res) {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: "Body request harus berupa objek JSON.",
    });
  }

  const { value: message, error } = validateNonEmptyMessage(body.message);
  if (error) {
    return res.status(400).json({
      success: false,
      message: error,
    });
  }

  try {
    const aiResponse = await requestPredictIntent(message);
    if (aiResponse.ok && aiResponse.body?.success) {
      return res.status(200).json({
        success: true,
        message: "Prediksi intent berhasil melalui backend",
        data: aiResponse.body.data,
      });
    }

    if (aiResponse.status === 400 || aiResponse.status === 422) {
      return res.status(aiResponse.status).json({
        success: false,
        message:
          aiResponse.body?.message
          || aiResponse.body?.detail?.[0]?.msg
          || "Input prediksi intent tidak valid.",
      });
    }

    return res.status(502).json({
      success: false,
      message: "Layanan AI gagal memproses prediksi intent.",
    });
  } catch (err) {
    return res.status(503).json({
      success: false,
      message: err.message || "Layanan AI sedang tidak tersedia.",
    });
  }
}

export async function respondChatbot(req, res) {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: "Body request harus berupa objek JSON.",
    });
  }

  const { value: message, error } = validateNonEmptyMessage(body.message);
  if (error) {
    return res.status(400).json({
      success: false,
      message: error,
    });
  }

  if (body.products !== undefined && body.products !== null && !Array.isArray(body.products)) {
    return res.status(400).json({
      success: false,
      message: "products harus berupa array atau null.",
    });
  }

  if (
    body.auto_reply_stock_enabled !== undefined
    && body.auto_reply_stock_enabled !== null
    && typeof body.auto_reply_stock_enabled !== "boolean"
  ) {
    return res.status(400).json({
      success: false,
      message: "auto_reply_stock_enabled harus berupa boolean atau null.",
    });
  }

  if (
    body.use_generative !== undefined
    && body.use_generative !== null
    && typeof body.use_generative !== "boolean"
  ) {
    return res.status(400).json({
      success: false,
      message: "use_generative harus berupa boolean atau null.",
    });
  }

  if (
    body.simulate_failure !== undefined
    && body.simulate_failure !== null
    && typeof body.simulate_failure !== "boolean"
  ) {
    return res.status(400).json({
      success: false,
      message: "simulate_failure harus berupa boolean atau null.",
    });
  }

  const result = await requestChatbotRespond({
    message,
    senderId: typeof body.sender_id === "string" ? body.sender_id : null,
    channel: typeof body.channel === "string" && body.channel.trim()
      ? body.channel.trim()
      : "simulator",
    products: body.products,
    useGenerative: typeof body.use_generative === "boolean" ? body.use_generative : true,
    autoReplyStockEnabled:
      typeof body.auto_reply_stock_enabled === "boolean"
        ? body.auto_reply_stock_enabled
        : undefined,
    simulateFailure: Boolean(body.simulate_failure),
  });

  if (result.errorMessage) {
    return res.status(result.status).json({
      success: false,
      message: result.errorMessage,
    });
  }

  return res.status(200).json({
    success: true,
    message: result.degraded
      ? "Respons fallback backend berhasil dibuat saat layanan AI terkendala"
      : "Respons chatbot berhasil dibuat melalui backend",
    data: result.data,
  });
}

export function verifyWhatsappWebhook(req, res) {
  const waConfig = getWhatsappConfig();
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (!waConfig.verifyTokenConfigured) {
    return res.status(503).json({
      success: false,
      message: "WHATSAPP_VERIFY_TOKEN belum dikonfigurasi pada server.",
    });
  }

  if (
    mode === "subscribe"
    && timingSafeStringEqual(token, waConfig.verifyToken)
    && typeof challenge === "string"
    && challenge.length > 0
  ) {
    return res.status(200).type("text/plain").send(challenge);
  }

  return res.status(403).json({
    success: false,
    message: "Verifikasi webhook WhatsApp gagal.",
  });
}

export async function receiveWhatsappWebhook(req, res) {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: "Body webhook harus berupa objek JSON.",
    });
  }

  const signatureHeader = req.get("x-hub-signature-256");
  const isMetaWebhook = body.object === "whatsapp_business_account";
  if (isMetaWebhook || signatureHeader !== undefined) {
    const waConfig = getWhatsappConfig();
    const sigCheck = verifyMetaWebhookSignature({
      rawBody: req.rawBody,
      signatureHeader,
      appSecret: waConfig.appSecret,
    });
    if (!sigCheck.ok) {
      return res.status(sigCheck.status).json({
        success: false,
        message: sigCheck.message,
      });
    }
  }

  const parsed = parseIncomingWebhookPayload(body);

  if (parsed.kind === "invalid") {
    return res.status(400).json({
      success: false,
      message: parsed.error,
    });
  }

  if (parsed.kind === "ignored_event") {
    return res.status(200).json({
      success: true,
      message: "Event webhook diterima tanpa pesan teks pelanggan",
      data: {
        ignored: true,
        reason: parsed.reason,
      },
    });
  }

  const { value: message, error } = validateNonEmptyMessage(parsed.message);
  if (error) {
    return res.status(400).json({
      success: false,
      message: error,
    });
  }

  const claim = claimWebhookMessage(parsed.provider, parsed.messageId);
  if (claim.duplicate) {
    return res.status(200).json({
      success: true,
      message: "Pesan webhook duplikat diabaikan",
      data: {
        ignored: true,
        duplicate: true,
        reason: "duplicate_message",
        provider: parsed.provider,
        message_id: parsed.messageId,
      },
    });
  }

  let chatbotResult;
  let delivery = {
    sent: false,
    delivery_mode: "simulator",
    reason: "simulator_channel",
  };

  try {
    chatbotResult = await requestChatbotRespond({
      message,
      senderId: parsed.senderId,
      channel: parsed.channel,
      products: parsed.products,
      useGenerative: parsed.useGenerative ?? true,
      autoReplyStockEnabled: parsed.autoReplyStockEnabled,
      simulateFailure: parsed.simulateFailure ?? false,
    });

    if (chatbotResult.errorMessage) {
      releaseWebhookMessage(parsed.provider, parsed.messageId);
      return res.status(chatbotResult.status).json({
        success: false,
        message: chatbotResult.errorMessage,
      });
    }

    if (parsed.provider === "meta_whatsapp") {
      delivery = await sendMetaWhatsappTextReply({
        to: parsed.senderId,
        text: chatbotResult.data.reply,
      });
    }

    completeWebhookMessage(parsed.provider, parsed.messageId);
  } catch (err) {
    releaseWebhookMessage(parsed.provider, parsed.messageId);
    throw err;
  }

  return res.status(200).json({
    success: true,
    message: "Pesan webhook berhasil diproses",
    data: {
      provider: parsed.provider,
      message_id: parsed.messageId,
      delivery,
      chatbot: chatbotResult.data,
    },
  });
}
