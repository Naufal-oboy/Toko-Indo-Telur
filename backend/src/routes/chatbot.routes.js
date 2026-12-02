import { Router } from "express";
import {
  getChatbotDeliveries,
  getChatbotDeliveryDetail,
  getChatbotHealth,
  getChatbotSettings,
  predictChatbotIntent,
  receiveWhatsappWebhook,
  respondChatbot,
  retryChatbotDelivery,
  updateChatbotSettings,
  verifyWhatsappWebhook,
} from "../controllers/chatbot.controller.js";

const router = Router();

router.get("/health", getChatbotHealth);
router.get("/settings", getChatbotSettings);
router.put("/settings", updateChatbotSettings);
router.post("/predict-intent", predictChatbotIntent);
router.post("/respond", respondChatbot);
router.get("/deliveries", getChatbotDeliveries);
router.get("/deliveries/:id", getChatbotDeliveryDetail);
router.post("/deliveries/:id/retry", retryChatbotDelivery);
router.get("/webhook", verifyWhatsappWebhook);
router.post("/webhook", receiveWhatsappWebhook);

export default router;
