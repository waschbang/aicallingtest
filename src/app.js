import express from 'express';
import morgan from 'morgan';
import axios from 'axios';
import { rawBodySaver } from './middleware/rawBody.js';
import webhookRouter from './routes/webhook.routes.js';
import { getVerify } from './controllers/webhook.controller.js';

const app = express();

// Parsers that also capture raw body for logging
app.use(express.json({ verify: rawBodySaver }));
app.use(express.urlencoded({ extended: true, verify: rawBodySaver }));

// Request logger
app.use(morgan('tiny'));

// Health
app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>AISensy Bridge Status</title>
      <style>
        body {
          font-family: Arial, sans-serif;
          max-width: 800px;
          margin: 50px auto;
          padding: 20px;
          background: #f5f5f5;
        }
        .container {
          background: white;
          padding: 30px;
          border-radius: 10px;
          box-shadow: 0 2px 10px rgba(0,0,0,0.1);
        }
        h1 { color: #25D366; }
        .status { 
          display: inline-block;
          padding: 10px 20px;
          background: #25D366;
          color: white;
          border-radius: 5px;
          margin: 20px 0;
        }
        .endpoint {
          background: #f8f9fa;
          padding: 15px;
          margin: 10px 0;
          border-radius: 5px;
          border-left: 4px solid #25D366;
        }
        code {
          background: #2d2d2d;
          color: #00ff00;
          padding: 2px 6px;
          border-radius: 3px;
        }
        .test-btn {
          background: #25D366;
          color: white;
          border: none;
          padding: 10px 20px;
          border-radius: 5px;
          cursor: pointer;
          margin: 10px 5px;
        }
        .test-btn:hover { background: #128C7E; }
        #result {
          background: #2d2d2d;
          color: #00ff00;
          padding: 15px;
          border-radius: 5px;
          margin-top: 20px;
          font-family: monospace;
          white-space: pre-wrap;
          display: none;
        }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>📞 AISensy Bridge Status</h1>
        <div class="status">✅ Server Running</div>
        
        <h2>Architecture</h2>
        <p>WhatsApp Call → AISensy → <strong>This Webhook</strong> → Janus → Asterisk → Vapi</p>
        
        <h2>Available Endpoints</h2>
        
        <div class="endpoint">
          <strong>POST /webhook/aisensy</strong><br>
          Main webhook endpoint for AISensy call events<br>
          <small>Configure this URL in your AISensy dashboard</small>
        </div>
        
        <div class="endpoint">
          <strong>GET /health</strong><br>
          Health check endpoint with configuration info
        </div>
        
        <div class="endpoint">
          <strong>GET /verify</strong><br>
          Webhook verification endpoint
        </div>
        
        <h2>Quick Tests</h2>
        <button class="test-btn" onclick="testHealth()">Test Health</button>
        <button class="test-btn" onclick="testJanus()">Test Janus Connection</button>
        
        <div id="result"></div>
        
        <h2>Configuration</h2>
        <div class="endpoint">
          <strong>Janus Server:</strong> <code>http://3.108.237.114:8089/janus</code><br>
          <strong>Asterisk SIP:</strong> <code>sip:172.31.1.192:5060</code><br>
          <strong>Vapi Extension:</strong> <code>mywhatsappbot</code>
        </div>
        
        <h2>Setup Instructions</h2>
        <ol>
          <li>Copy your Render webhook URL</li>
          <li>Go to AISensy Dashboard → Settings → Webhooks</li>
          <li>Add webhook URL: <code>https://your-app.onrender.com/webhook/aisensy</code></li>
          <li>Make a test call to your AISensy WhatsApp number</li>
          <li>Check logs for call flow</li>
        </ol>
      </div>
      
      <script>
        function testHealth() {
          showResult('Testing /health endpoint...');
          fetch('/health')
            .then(r => r.json())
            .then(data => showResult('✅ Health Check:\n' + JSON.stringify(data, null, 2)))
            .catch(err => showResult('❌ Error: ' + err.message));
        }
        
        function testJanus() {
          showResult('Testing Janus connection from server...');
          fetch('/test/janus')
            .then(r => r.json())
            .then(data => showResult('✅ Janus Test:\n' + JSON.stringify(data, null, 2)))
            .catch(err => showResult('❌ Error: ' + err.message));
        }
        
        function showResult(text) {
          const el = document.getElementById('result');
          el.textContent = text;
          el.style.display = 'block';
        }
      </script>
    </body>
    </html>
  `);
});

app.get('/health', (req, res) => {
  res.json({
    status: 'running',
    service: 'AISensy → Janus → Asterisk → Vapi Bridge',
    timestamp: new Date().toISOString(),
    config: {
      janusServer: 'http://3.108.237.114:8089/janus',
      asteriskSip: 'sip:172.31.1.192:5060',
      vapiExtension: 'mywhatsappbot',
    },
  });
});

app.get('/verify', getVerify);

// Test Janus connection endpoint
app.get('/test/janus', async (req, res) => {
  try {
    const response = await axios.post(
      'http://3.108.237.114:8089/janus',
      {
        janus: 'info',
        transaction: 'test123',
      },
      {
        timeout: 5000,
      }
    );

    res.json({
      status: 'success',
      message: 'Janus is reachable from Render',
      janusVersion: response.data.version_string,
      janusName: response.data.name,
    });
  } catch (error) {
    res.status(500).json({
      status: 'error',
      message: 'Cannot reach Janus',
      error: error.message,
      hint: 'Make sure port 8089 is open in AWS Security Group',
    });
  }
});

// Test webhook endpoint
app.post('/test/webhook', (req, res) => {
  console.log('Test webhook received:', req.body);
  res.json({
    received: true,
    message: 'Webhook is working!',
    body: req.body,
  });
});

// Routes
app.use('/webhook', webhookRouter);

export default app;
