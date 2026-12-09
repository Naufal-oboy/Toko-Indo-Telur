import crypto from "node:crypto";

function parseBearerToken(authorization) {
  if (typeof authorization !== "string") {
    return null;
  }

  const match = /^Bearer ([^\s]+)$/.exec(authorization.trim());
  return match?.[1] || null;
}

const PLACEHOLDER_ADMIN_KEY = "replace_with_a_strong_random_secret";

export function requireChatbotAdminApiKey(req, res, next) {
  const expectedKey = (process.env.CHATBOT_ADMIN_API_KEY || "").trim();
  const minLength = process.env.NODE_ENV === "production" ? 16 : 1;
  if (!expectedKey || expectedKey === PLACEHOLDER_ADMIN_KEY || expectedKey.length < minLength) {
    return res.status(503).json({
      success: false,
      message: "Layanan administrasi chatbot belum tersedia.",
    });
  }

  const providedKey = parseBearerToken(req.get("authorization"));
  if (!providedKey) {
    return res.status(401).json({
      success: false,
      message: "Kredensial administrasi chatbot tidak valid.",
    });
  }

  const expectedBuffer = Buffer.from(expectedKey, "utf8");
  const providedBuffer = Buffer.from(providedKey, "utf8");
  if (
    expectedBuffer.length !== providedBuffer.length
    || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    return res.status(401).json({
      success: false,
      message: "Kredensial administrasi chatbot tidak valid.",
    });
  }

  return next();
}

export function requireChatbotSimulator(req, res, next) {
  const simulatorEnabled = process.env.CHATBOT_SIMULATOR_ENABLED === "true";
  if (process.env.NODE_ENV === "production" || !simulatorEnabled) {
    return res.status(403).json({
      success: false,
      message: "Simulator chatbot tidak tersedia.",
    });
  }

  return next();
}