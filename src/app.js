import express from 'express';
import morgan from 'morgan';
import { rawBodySaver } from './middleware/rawBody.js';
import webhookRouter from './routes/webhook.routes.js';

const app = express();

// Parsers that also capture raw body for logging
app.use(express.json({ verify: rawBodySaver }));
app.use(express.urlencoded({ extended: true, verify: rawBodySaver }));

// Request logger
app.use(morgan('tiny'));

// Health
app.get('/', (req, res) => {
  res.json({ ok: true, message: 'Webhook listener is running' });
});

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

// Routes
app.use('/webhook', webhookRouter);

export default app;
