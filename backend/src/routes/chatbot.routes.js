import { Router } from "express";
import {
  getChatbotHealth,
  getChatbotSettings,
  predictChatbotIntent,
  receiveWhatsappWebhook,
  respondChatbot,
  updateChatbotSettings,
  verifyWhatsappWebhook,
} from "../controllers/chatbot.controller.js";

const router = Router();

router.get("/health", getChatbotHealth);
router.get("/settings", getChatbotSettings);
router.put("/settings", updateChatbotSettings);
router.post("/predict-intent", predictChatbotIntent);
router.post("/respond", respondChatbot);
router.get("/webhook", verifyWhatsappWebhook);
router.post("/webhook", receiveWhatsappWebhook);

export default router;
