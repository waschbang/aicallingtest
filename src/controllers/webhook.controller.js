// webhook.controller.js - FINAL FIXED VERSION
import axios from 'axios';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

let RTCPeerConnection = null;
let RTCSessionDescription = null;

try {
  const wrtc = require('wrtc');
  RTCPeerConnection = wrtc.RTCPeerConnection;
  RTCSessionDescription = wrtc.RTCSessionDescription;
} catch (_) {
  console.warn('⚠️  wrtc module not available');
}

const pcStore = new Map();

// ===== CONFIGURATION =====
const JANUS_SERVER = 'http://3.108.237.114:8089/janus';
const ASTERISK_SIP = 'sip:172.31.1.192:5060';
const VAPI_EXTENSION = 'mywhatsappbot';

const VERIFY_TOKEN = 'my_secret_verify_token_12345';

// Store Janus sessions
const janusSessions = new Map();

// ===== UTILITY FUNCTIONS =====
function randomString(len = 12) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

async function waitForIceGatheringComplete(pc, timeoutMs = 2000) {
  if (!pc || pc.iceGatheringState === 'complete') return;
  await Promise.race([
    new Promise((resolve) => {
      const onState = () => {
        if (pc.iceGatheringState === 'complete') {
          try {
            pc.removeEventListener('icegatheringstatechange', onState);
          } catch (_) {}
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', onState);
      onState();
    }),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

async function pollJanusEvent(sessionId, timeout = 5000) {
  const startTime = Date.now();
  
  while (Date.now() - startTime < timeout) {
    try {
      const response = await axios.get(`${JANUS_SERVER}/${sessionId}?maxev=1`, {
        timeout: 2000
      });
      
      const event = response.data;
      
      if (event?.jsep || event?.plugindata?.data?.result) {
        return event;
      }
      
      await new Promise(resolve => setTimeout(resolve, 200));
    } catch (error) {
      // Ignore timeout errors, continue polling
      if (!error.message?.includes('timeout')) {
        console.error('Janus poll error:', error.message);
      }
    }
  }
  
  return null;
}

// ===== JANUS FUNCTIONS =====
async function createJanusSession(callId) {
  console.log(`[${callId}] 🔧 Creating Janus session...`);
  
  const response = await axios.post(JANUS_SERVER, {
    janus: 'create',
    transaction: randomString()
  }, { timeout: 5000 });
  
  const sessionId = response.data.data.id;
  console.log(`[${callId}] ✅ Janus session: ${sessionId}`);
  
  return sessionId;
}

async function attachSipPlugin(callId, sessionId) {
  console.log(`[${callId}] 🔌 Attaching SIP plugin...`);
  
  const response = await axios.post(`${JANUS_SERVER}/${sessionId}`, {
    janus: 'attach',
    plugin: 'janus.plugin.sip',
    transaction: randomString()
  }, { timeout: 5000 });
  
  const handleId = response.data.data.id;
  console.log(`[${callId}] ✅ SIP handle: ${handleId}`);
  
  return handleId;
}

async function registerToAsterisk(callId, sessionId, handleId) {
  console.log(`[${callId}] 📝 Registering to Asterisk as guest...`);
  
  const response = await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
    janus: 'message',
    transaction: randomString(),
    body: {
      request: 'register',
      type: 'guest',
      username: 'guest',  // ✅ FIXED: Added mandatory username
      display_name: `WhatsApp-${callId.substring(0, 8)}`,
      proxy: ASTERISK_SIP,
      send_register: false  // ✅ FIXED: Must be false for guest
    }
  }, { timeout: 5000 });
  
  console.log(`[${callId}] ✅ Guest registration sent (${response.data.janus})`);
  
  // Guest mode doesn't need to wait for registration event
  return true;
}

async function makeJanusCall(callId, sessionId, handleId, sdpOffer) {
  console.log(`[${callId}] 📞 Making call via Janus to Vapi...`);
  console.log(`[${callId}] 📍 Target: sip:${VAPI_EXTENSION}@172.31.1.192:5060`);
  
  const response = await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
    janus: 'message',
    transaction: randomString(),
    body: {
      request: 'call',
      uri: `sip:${VAPI_EXTENSION}@172.31.1.192:5060`
    },
    jsep: {
      type: 'offer',
      sdp: sdpOffer
    }
  }, { timeout: 5000 });
  
  console.log(`[${callId}] 📤 Call initiated (${response.data.janus}), waiting for answer...`);
  
  // Poll for answer with more attempts and better logging
  let attempts = 0;
  const maxAttempts = 40;  // 40 * 300ms = 12 seconds
  
  while (attempts < maxAttempts) {
    const event = await pollJanusEvent(sessionId, 500);
    
    if (event?.jsep?.type === 'answer') {
      console.log(`[${callId}] ✅ Got SDP answer from Vapi!`);
      return event.jsep.sdp;
    }
    
    if (event?.plugindata?.data?.result?.event === 'proceeding') {
      console.log(`[${callId}] 📞 Call proceeding...`);
    }
    
    if (event?.plugindata?.data?.result?.event === 'accepted') {
      console.log(`[${callId}] 📞 Call accepted by Vapi`);
    }
    
    if (event?.plugindata?.data?.result?.event === 'hangup') {
      const code = event.plugindata?.data?.result?.code || 'unknown';
      const reason = event.plugindata?.data?.result?.reason || 'unknown';
      console.error(`[${callId}] ❌ Call rejected by Vapi - Code: ${code}, Reason: ${reason}`);
      throw new Error(`Call rejected: ${reason} (${code})`);
    }
    
    attempts++;
    await new Promise(r => setTimeout(r, 300));
  }
  
  console.error(`[${callId}] ❌ No answer from Vapi after ${maxAttempts * 0.3} seconds`);
  throw new Error(`Call timeout - no answer from Vapi after ${maxAttempts * 0.3} seconds`);
}

async function hangupJanusCall(callId, sessionId, handleId) {
  console.log(`[${callId}] 📴 Hanging up Janus call...`);
  
  try {
    await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
      janus: 'message',
      transaction: randomString(),
      body: { request: 'hangup' }
    }, { timeout: 5000 });
    
    console.log(`[${callId}] ✅ Hangup sent`);
  } catch (error) {
    console.error(`[${callId}] ⚠️ Hangup error:`, error.message);
  }
}

// ===== WEBHOOK HANDLERS =====
export function getVerify(req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  
  if (mode === 'subscribe' && token && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  
  return res.status(200).json({
    method: 'GET',
    path: req.path,
    headers: req.headers,
    query: req.query,
  });
}

export async function postWebhook(req, res) {
  console.log('\n' + '='.repeat(80));
  console.log('🔔 WEBHOOK RECEIVED @', new Date().toISOString());
  console.log('='.repeat(80));
  console.log('📋 Method:', req.method);
  console.log('📋 URL:', req.url);
  console.log('📋 Path:', req.path);
  console.log('📦 Body Keys:', Object.keys(req.body));
  console.log('='.repeat(80));
  
  const body = req.body;
  
  try {
    // ===== HANDLE INBOUND WHATSAPP CALL =====
    const waCalls = body?.entry?.[0]?.changes?.[0]?.value?.calls;
    
    if (Array.isArray(waCalls) && waCalls.length > 0) {
      const first = waCalls[0];
      const event = first?.event;
      const direction = first?.direction;
      const sessionSdp = first?.session?.sdp;
      const sdpType = first?.session?.sdp_type;
      const inboundCallId = first?.id;
      const callerNumber = first?.from;
      
      // Truncate long call IDs for readability
      const shortCallId = inboundCallId?.length > 20 
        ? inboundCallId.substring(0, 20) + '...'
        : inboundCallId;
      
      console.log('📞 Call Event:', {
        inboundCallId: shortCallId,
        event,
        direction,
        sdpType,
        from: callerNumber,
        sdpLength: sessionSdp?.length || 0
      });
      
      // ===== PROCESS INCOMING CALL WITH SDP OFFER =====
      if (event === 'connect' && sdpType === 'offer' && sessionSdp) {
        console.log(`\n[${shortCallId}] 🚀 PROCESSING WHATSAPP CALL VIA JANUS`);
        console.log(`[${shortCallId}] 🛣️  Path: WhatsApp → Janus → Asterisk → Vapi`);
        
        try {
          // Step 1: Create Janus session
          const sessionId = await createJanusSession(inboundCallId);
          
          // Step 2: Attach SIP plugin
          const handleId = await attachSipPlugin(inboundCallId, sessionId);
          
          // Step 3: Register to Asterisk
          await registerToAsterisk(inboundCallId, sessionId, handleId);
          
          // Step 4: Make call with SDP offer
          const sdpAnswer = await makeJanusCall(
            inboundCallId,
            sessionId,
            handleId,
            sessionSdp
          );
          
          // Step 5: Store session for cleanup
          janusSessions.set(inboundCallId, {
            sessionId,
            handleId,
            callerNumber,
            startTime: new Date()
          });
          
          console.log(`[${shortCallId}] ✅ CALL BRIDGED SUCCESSFULLY!`);
          console.log(`[${shortCallId}] 🎉 Bidirectional audio should now be active`);
          
          // Return SDP answer to AISensy
          return res.status(200).json({
            ok: true,
            inboundCallId,
            direction,
            event,
            sdpAnswer: sdpAnswer,
            bridgeType: 'janus-sip',
            asteriskBridged: true,
            vapiConnected: true
          });
          
        } catch (janusError) {
          console.error(`[${shortCallId}] ❌ JANUS BRIDGE FAILED:`, janusError.message);
          console.error(`[${shortCallId}] 📋 Error details:`, janusError.stack);
          
          // Fallback: Generate SDP answer without bridge
          if (RTCPeerConnection && RTCSessionDescription) {
            try {
              console.log(`[${shortCallId}] ⚠️  Attempting fallback SDP answer...`);
              
              const pc = new RTCPeerConnection({
                iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
              });
              
              pc.addTransceiver('audio', { direction: 'sendrecv' });
              await pc.setRemoteDescription(
                new RTCSessionDescription({ type: 'offer', sdp: sessionSdp })
              );
              
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              await waitForIceGatheringComplete(pc, 2000);
              
              console.log(`[${shortCallId}] ⚠️  Returning fallback SDP (no Janus bridge)`);
              
              return res.status(200).json({
                ok: true,
                inboundCallId,
                sdpAnswer: pc.localDescription?.sdp,
                bridgeType: 'fallback',
                janusError: janusError.message,
                warning: 'Call connected but not bridged to Vapi'
              });
              
            } catch (sdpError) {
              console.error(`[${shortCallId}] ❌ Fallback also failed:`, sdpError.message);
            }
          }
          
          return res.status(500).json({
            error: 'Failed to bridge call',
            janusError: janusError.message
          });
        }
      }
      
      // ===== HANDLE CALL DISCONNECT =====
      if (event === 'disconnect' || event === 'terminated') {
        console.log(`\n[${shortCallId}] 📴 CALL ENDED`);
        
        const janusSession = janusSessions.get(inboundCallId);
        
        if (janusSession) {
          await hangupJanusCall(
            inboundCallId,
            janusSession.sessionId,
            janusSession.handleId
          );
          
          const duration = Math.floor((Date.now() - janusSession.startTime.getTime()) / 1000);
          console.log(`[${shortCallId}] ⏱️  Duration: ${duration}s`);
          
          janusSessions.delete(inboundCallId);
        }
        
        if (pcStore.has(inboundCallId)) {
          const pc = pcStore.get(inboundCallId);
          pc.close();
          pcStore.delete(inboundCallId);
        }
        
        return res.status(200).json({
          ok: true,
          event: 'terminated',
          inboundCallId
        });
      }
    }
  } catch (e) {
    console.error('❌ Webhook error:', e?.message || e);
    console.error(e.stack);
  }
  
  return res.status(200).json({ received: true });
}

export async function initiateCall(req, res) {
  return res.status(501).json({
    message: 'Outbound calls not implemented yet'
  });
}