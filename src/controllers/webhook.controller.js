// webhook.controller.js - FINAL FIXED VERSION (with Changes)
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
// CHANGE 1: Dial LOCAL Asterisk extension 's' (hits from-janus dialplan → Vapi)
const VAPI_EXTENSION = 's';  // NEW: Local ext to trigger dialplan forward to Vapi

const ASTERISK_HOST = '172.31.1.192';  // NEW: Internal host (co-located with Janus)
const ASTERISK_SIP = `sip:${ASTERISK_HOST}:5060`;
const JANUS_SERVER = 'http://3.108.237.114:8089/janus';  // Public for external access if needed

const VERIFY_TOKEN = 'my_secret_verify_token_12345';

// Store Janus sessions (unchanged)
const janusSessions = new Map();

// ===== UTILITY FUNCTIONS ===== (unchanged)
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

// CHANGE 2: Extend polling timeout to 15s for Vapi ring; add event filtering
async function pollJanusEvent(sessionId, timeout = 15000) {  // NEW: 15s timeout for Vapi
  const startTime = Date.now();
  
  while (Date.now() - startTime < timeout) {
    try {
      const response = await axios.get(`${JANUS_SERVER}/${sessionId}?maxev=1`, {
        timeout: 2000
      });
      
      const event = response.data;
      
      // NEW: Filter for call events only
      if (event?.jsep || (event?.plugindata?.data?.result && event.plugindata.data.result.event)) {
        return event;
      }
      
      await new Promise(resolve => setTimeout(resolve, 300));  // CHANGED: 300ms poll interval
    } catch (error) {
      if (!error.message?.includes('timeout')) {
        console.error('Janus poll error:', error.message);
      }
    }
  }
  
  return null;
}

// ===== JANUS FUNCTIONS =====
// CHANGE 3: Switch to REGISTERED mode (auth required by [janus] endpoint)
async function registerToAsterisk(callId, sessionId, handleId) {
  console.log(`[${callId}] 📝 Registering to Asterisk (authenticated)...`);
  
  const response = await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
    janus: 'message',
    transaction: randomString(),
    body: {
      request: 'register',
      type: 'register',  // CHANGED: From 'guest' to 'register'
      username: 'janus',  // NEW: Matches pjsip.conf [janus-auth]
      secret: 'januspassword',  // NEW: Matches pjsip.conf [janus-auth]
      display_name: `WhatsApp-${callId.substring(0, 8)}`,
      proxy: ASTERISK_SIP,
      send_register: true  // CHANGED: true for registered mode
    }
  }, { timeout: 5000 });
  
  console.log(`[${callId}] ✅ Auth registration sent (${response.data.janus})`);
  
  // NEW: Wait briefly for registration ACK
  await new Promise(r => setTimeout(r, 1000));
  
  return true;
}

// CHANGE 4: Dial LOCAL Asterisk extension to trigger dialplan → Vapi
async function makeJanusCall(callId, sessionId, handleId, sdpOffer) {
  console.log(`[${callId}] 📞 Making call via Janus to Asterisk (then Vapi)...`);
  console.log(`[${callId}] 📍 Target: sip:${VAPI_EXTENSION}@${ASTERISK_HOST}:5060 (dialplan forwards to Vapi)`);
  
  const response = await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
    janus: 'message',
    transaction: randomString(),
    body: {
      request: 'call',
      uri: `sip:${VAPI_EXTENSION}@${ASTERISK_HOST}:5060`  // CHANGED: Local ext 's' @ Asterisk
    },
    jsep: {
      type: 'offer',
      sdp: sdpOffer
    }
  }, { timeout: 5000 });
  
  console.log(`[${callId}] 📤 Call to Asterisk initiated (${response.data.janus}), waiting for Vapi answer...`);
  
  // CHANGED: More attempts (50 * 300ms = 15s) for full chain (Janus→Asterisk→Vapi)
  let attempts = 0;
  const maxAttempts = 50;
  
  while (attempts < maxAttempts) {
    const event = await pollJanusEvent(sessionId, 500);
    
    if (event?.jsep?.type === 'answer') {
      console.log(`[${callId}] ✅ Got SDP answer from Vapi via Asterisk!`);
      return event.jsep.sdp;
    }
    
    // NEW: Better event logging
    const result = event?.plugindata?.data?.result;
    if (result?.event) {
      console.log(`[${callId}] 📞 Event: ${result.event} (code: ${result.code || 'N/A'})`);
    }
    
    if (result?.event === 'hangup') {
      const code = result?.code || 'unknown';
      const reason = result?.reason || 'unknown';
      console.error(`[${callId}] ❌ Call ended: ${reason} (${code})`);
      throw new Error(`Call ended: ${reason} (${code})`);
    }
    
    attempts++;
    await new Promise(r => setTimeout(r, 300));
  }
  
  console.error(`[${callId}] ❌ No answer after ${maxAttempts * 0.3}s (check Asterisk logs)`);
  throw new Error(`Call timeout - no answer from Vapi via Asterisk after ${maxAttempts * 0.3}s`);
}

// CHANGE 5: Add 'terminate' to disconnect handling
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

// ===== WEBHOOK HANDLERS ===== (mostly unchanged, but add terminate)
export function getVerify(req, res) {
  // Unchanged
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
  // Enhanced logging (unchanged)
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
      
      // Truncate long call IDs for readability (unchanged)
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
          // Step 1: Create Janus session (unchanged)
          const sessionId = await createJanusSession(inboundCallId);
          
          // Step 2: Attach SIP plugin (unchanged)
          const handleId = await attachSipPlugin(inboundCallId, sessionId);
          
          // Step 3: Register to Asterisk (now authenticated)
          await registerToAsterisk(inboundCallId, sessionId, handleId);
          
          // Step 4: Make call with SDP offer (now to local Asterisk ext)
          const sdpAnswer = await makeJanusCall(
            inboundCallId,
            sessionId,
            handleId,
            sessionSdp
          );
          
          // Step 5: Store session for cleanup (unchanged)
          janusSessions.set(inboundCallId, {
            sessionId,
            handleId,
            callerNumber,
            startTime: new Date()
          });
          
          console.log(`[${shortCallId}] ✅ CALL BRIDGED SUCCESSFULLY!`);
          console.log(`[${shortCallId}] 🎉 Bidirectional audio should now be active`);
          
          // Return SDP answer to AISensy (unchanged)
          return res.status(200).json({
            ok: true,
            inboundCallId,
            direction,
            event,
            sdpAnswer: sdpAnswer,
            bridgeType: 'janus-sip-asterisk-vapi',  // NEW: Accurate label
            asteriskBridged: true,
            vapiConnected: true
          });
          
        } catch (janusError) {
          console.error(`[${shortCallId}] ❌ JANUS BRIDGE FAILED:`, janusError.message);
          console.error(`[${shortCallId}] 📋 Error details:`, janusError.stack);
          
          // Fallback SDP (unchanged, but log bridgeType)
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
              
              console.log(`[${shortCallId}] ⚠️  Returning fallback SDP (no Janus/Asterisk/Vapi bridge)`);
              
              return res.status(200).json({
                ok: true,
                inboundCallId,
                sdpAnswer: pc.localDescription?.sdp,
                bridgeType: 'fallback-webrtc-only',
                janusError: janusError.message,
                warning: 'Call connected but not bridged to Vapi via Asterisk'
              });
              
            } catch (sdpError) {
              console.error(`[${shortCallId}] ❌ Fallback also failed:`, sdpError.message);
            }
          }
          
          return res.status(500).json({
            error: 'Failed to bridge call via Janus/Asterisk',
            janusError: janusError.message
          });
        }
      }
      
      // ===== HANDLE CALL DISCONNECT =====
      // CHANGE 6: Add 'terminate' (from AISensy logs)
      if (event === 'disconnect' || event === 'terminated' || event === 'terminate') {  // NEW: + 'terminate'
        console.log(`\n[${shortCallId}] 📴 CALL ENDED (${event})`);
        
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
        
        // NEW: Cleanup WebRTC PC too
        if (pcStore.has(inboundCallId)) {
          const pc = pcStore.get(inboundCallId);
          pc.close();
          pcStore.delete(inboundCallId);
          console.log(`[${shortCallId}] 🧹 WebRTC PC cleaned up`);
        }
        
        return res.status(200).json({
          ok: true,
          event,
          inboundCallId,
          cleanedUp: true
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
  // Unchanged: Outbound placeholder
  return res.status(501).json({
    message: 'Outbound calls not implemented yet'
  });
}