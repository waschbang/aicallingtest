import dotenv from 'dotenv';
import app from './app.js';

dotenv.config();

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  const baseUrl = `http://localhost:${PORT}`;
  console.log(`Server listening on ${baseUrl}`);
  console.log(`Health check: GET ${baseUrl}/health`);
  console.log(`Webhook receiver: POST ${baseUrl}/webhook`);
  console.log(`Initiate call: POST ${baseUrl}/webhook/initiate`);
});
