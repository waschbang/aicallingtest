# Webhook Listener (Node.js / Express)

Minimal server to receive webhooks from Meta (Facebook/Instagram), AiSensy, or any provider and log everything that hits the URL.

## Features

- **GET /webhook**: Handles Meta verification using `hub.challenge` when `VERIFY_TOKEN` matches.
- **POST /webhook**: Accepts and logs headers, query, raw body, and parsed body.
- **Health**: `GET /` returns a simple JSON.

## Project Structure

```
src/
  controllers/
    webhook.controller.js
  middleware/
    rawBody.js
  routes/
    webhook.routes.js
  app.js
  index.js
.env.example
package.json
README.md
```

## Setup

1. Install Node.js 18+.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Create a `.env` file (see `.env.example`):
   ```env
   PORT=3000
   VERIFY_TOKEN=your_meta_verify_token
   ```

## Run

- Development (Node 18+):
  ```bash
  npm run dev
  ```
- Production:
  ```bash
  npm start
  ```

The server will be available at `http://localhost:3000` (or the port you set).

## Endpoints

- `GET /` – health check.
- `GET /webhook` – Meta verification (responds with `hub.challenge` when `hub.mode=subscribe` and token matches `VERIFY_TOKEN`).
- `POST /webhook` – receives any webhook payload and logs headers, query, raw body, and parsed body; responds `{ received: true }`.

## Exposing to Internet

To test with Meta/AiSensy, your server must be publicly reachable.
- Use a tunneling tool like `ngrok` or `cloudflared` to expose `http://localhost:3000`.
- Configure your provider to call: `https://<your-public-domain>/webhook`.

## Notes

- For non-JSON payloads (XML/text), the app still logs the `rawBody` exactly as received.
