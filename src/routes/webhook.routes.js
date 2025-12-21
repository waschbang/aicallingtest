import { Router } from 'express';
import { getVerify, initiateCall, postWebhook } from '../controllers/webhook.controller.js';

const router = Router();

// Meta verification and generic GET logging
router.get('/', getVerify);

// Initiate AiSensy call
router.post('/initiate', initiateCall);

// Generic receiver
router.post('/aisensy', postWebhook);
router.post('/', postWebhook);

export default router;
