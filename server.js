import express from 'express';
import morgan from 'morgan';
import dotenv from 'dotenv';
import crypto from 'node:crypto';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Capture raw body for signature verification when needed
function rawBodySaver(req, res, buf) {
  if (buf && buf.length) {
    req.rawBody = buf.toString('utf8');
  }
}

// Use raw body for all content types so we can log exact payload
app.use(express.json({ verify: rawBodySaver }));
app.use(express.urlencoded({ extended: true, verify: rawBodySaver }));
app.use((req, res, next) => {
  // For non-JSON payloads, keep raw data too
  if (!req.rawBody && req.readable) {
    // no-op: express.json/urlencoded already captured raw body
  }
  next();
});

// Request logger
app.use(morgan('tiny'));

// Health check
app.get('/', (req, res) => {
  res.json({ ok: true, message: 'Webhook listener is running' });
});

// Meta (Facebook/Instagram) webhook verification
// Meta will call GET /webhook?"hub.mode"=subscribe&"hub.verify_token"=...&"hub.challenge"=...
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const VERIFY_TOKEN = process.env.VERIFY_TOKEN;

  if (mode === 'subscribe' && token && VERIFY_TOKEN && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }

  // Not verification, just echo details
  res.status(200).json({
    method: 'GET',
    path: req.path,
    headers: req.headers,
    query: req.query,
  });
});

// Generic webhook receiver (Meta, AiSensy, etc.)
app.post('/webhook', (req, res) => {
  // Optionally verify signatures if configured
  try {
    verifyMetaSignatureIfPresent(req);
  } catch (e) {
    console.error('Signature verification failed:', e.message);
    return res.status(401).json({ error: 'invalid signature' });
  }

  // Log request details
  console.log('--- Incoming /webhook request ---');
  console.log('Headers:', req.headers);
  console.log('Query:', req.query);
  console.log('Raw body:', req.rawBody || null);
  console.log('Parsed body:', req.body || null);

  // Respond 200 OK to acknowledge receipt
  res.status(200).json({ received: true });
});

function verifyMetaSignatureIfPresent(req) {
  // Meta sends X-Hub-Signature-256 header as sha256=hex
  const sigHeader = req.header('x-hub-signature-256');
  const appSecret = process.env.APP_SECRET; // Optional: set if you want signature verification

  if (!sigHeader || !appSecret) return; // nothing to verify

  const [scheme, signature] = sigHeader.split('=');
  if (scheme !== 'sha256' || !signature) throw new Error('Unsupported signature scheme');

  const hmac = crypto.createHmac('sha256', appSecret);
  hmac.update(req.rawBody || '', 'utf8');
  const expected = hmac.digest('hex');

  const valid = timingSafeEqualHex(signature, expected);
  if (!valid) throw new Error('Signature mismatch');
}

function timingSafeEqualHex(a, b) {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'internal_error' });
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
