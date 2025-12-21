// webhook.controller.js - AISensy + Janus + Asterisk + Vapi Integration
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
  console.warn('⚠️  wrtc module not available - WebRTC features limited');
}

const pcStore = new Map();

// ===== CONFIGURATION =====
// const JANUS_SERVER = 'http://localhost:8089/janus';
const JANUS_SERVER = 'http://3.108.237.114:8089/janus';
const ASTERISK_SIP = 'sip:172.31.1.192:5060';
const VAPI_EXTENSION = 'mywhatsappbot'; // From pjsip.conf

// Asterisk ARI (kept for compatibility)
const ASTERISK_HOST = '3.108.237.114';
const ASTERISK_ARI_PORT = '8088';
const ASTERISK_ARI_USER = 'asterisk';
const ASTERISK_ARI_PASS = 'SecurePass123';
const ASTERISK_ARI_URL = `http://${ASTERISK_HOST}:${ASTERISK_ARI_PORT}/ari`;
const ASTERISK_AUTH = Buffer.from(`${ASTERISK_ARI_USER}:${ASTERISK_ARI_PASS}`).toString('base64');

const VERIFY_TOKEN = 'my_secret_verify_token_12345';

// Store Janus sessions for active calls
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

async function pollJanusEvent(sessionId, timeout = 10000) {
  const startTime = Date.now();
  
  while (Date.now() - startTime < timeout) {
    try {
      const response = await axios.get(`${JANUS_SERVER}/${sessionId}?maxev=1`);
      const event = response.data;
      
      if (event.jsep || event.plugindata?.data?.result) {
        return event;
      }
      
      await new Promise(resolve => setTimeout(resolve, 200));
    } catch (error) {
      console.error('Janus poll error:', error.message);
    }
  }
  
  return null;
}

// ===== JANUS INTEGRATION FUNCTIONS =====

async function createJanusSession(callId) {
  console.log(`[${callId}] 🔧 Creating Janus session...`);
  
  const response = await axios.post(JANUS_SERVER, {
    janus: 'create',
    transaction: randomString()
  });
  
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
  });
  
  const handleId = response.data.data.id;
  console.log(`[${callId}] ✅ SIP handle: ${handleId}`);
  
  return handleId;
}

async function registerToAsterisk(callId, sessionId, handleId) {
  console.log(`[${callId}] 📝 Registering to Asterisk...`);
  
  await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
    janus: 'message',
    transaction: randomString(),
    body: {
      request: 'register',
      type: 'guest',
      username: `${ASTERISK_SIP}/aisensy-${callId.substring(0, 8)}`,
      authuser: 'janus',
      secret: 'januspassword',
      proxy: ASTERISK_SIP,
      send_register: true
    }
  });
  
  console.log(`[${callId}] ⏳ Waiting for registration...`);
  
  let attempts = 0;
  while (attempts < 15) {
    const event = await pollJanusEvent(sessionId, 1000);
    
    if (event?.plugindata?.data?.result?.event === 'registered') {
      console.log(`[${callId}] ✅ Registered to Asterisk`);
      return true;
    }
    
    attempts++;
    await new Promise(r => setTimeout(r, 400));
  }
  
  throw new Error('Asterisk registration timeout');
}

async function makeJanusCall(callId, sessionId, handleId, sdpOffer) {
  console.log(`[${callId}] 📞 Making call via Janus...`);
  
  await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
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
  });
  
  console.log(`[${callId}] 📤 Call request sent, waiting for answer...`);
  
  let attempts = 0;
  while (attempts < 30) {
    const event = await pollJanusEvent(sessionId, 500);
    
    if (event?.jsep?.type === 'answer') {
      console.log(`[${callId}] ✅ Got SDP answer`);
      return event.jsep.sdp;
    }
    
    if (event?.plugindata?.data?.result?.event === 'accepted') {
      console.log(`[${callId}] 📞 Call accepted`);
    }
    
    if (event?.plugindata?.data?.result?.event === 'hangup') {
      throw new Error('Call rejected');
    }
    
    attempts++;
    await new Promise(r => setTimeout(r, 300));
  }
  
  throw new Error('Call timeout - no answer');
}

async function hangupJanusCall(callId, sessionId, handleId) {
  console.log(`[${callId}] 📴 Hanging up Janus call...`);
  
  try {
    await axios.post(`${JANUS_SERVER}/${sessionId}/${handleId}`, {
      janus: 'message',
      transaction: randomString(),
      body: { request: 'hangup' }
    });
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

export async function initiateCall(req, res) {
  try {
    const to = req.body?.to;
    const apiKey = req.body?.apiKey;
    const projectId = req.body?.projectId;
    const opaqueId = req.body?.opaqueId || `call-${Date.now()}`;

    if (!to || !apiKey || !projectId) {
      return res.status(400).json({ message: 'to, apiKey, projectId required' });
    }

    if (!RTCPeerConnection) {
      return res.status(501).json({ 
        message: "Server WebRTC not available. Install 'wrtc' to enable." 
      });
    }

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    pcStore.set(opaqueId, pc);

    const payload = {
      to,
      sdp: pc.localDescription.sdp,
      biz_opaque_callback_data: opaqueId,
    };

    const response = await axios.post(
      'https://apis.aisensy.com/project-apis/v1/call/initiate',
      payload,
      {
        headers: {
          'Content-Type': 'application/json',
          'x-aisensy-project-api-pwd': apiKey,
          Project: projectId,
        },
        timeout: 15000,
      },
    );

    return res.status(200).json({ 
      success: true, 
      opaqueId, 
      result: response.data 
    });
    
  } catch (err) {
    return res.status(500).json({ 
      success: false, 
      error: err?.message || 'Unknown error' 
    });
  }
}

export async function postWebhook(req, res) {
  const timestamp = new Date().toISOString();
  console.log('\n========================================');
  console.log(`🔔 WEBHOOK RECEIVED - ${timestamp}`);
  console.log('========================================');
  console.log('📋 Headers:', JSON.stringify(req.headers, null, 2));
  console.log('📦 Body:', JSON.stringify(req.body, null, 2));
  console.log('🔗 URL:', req.url);
  console.log('🌐 Method:', req.method);
  console.log('========================================\n');

  console.log('\n🔔 ========== AISENSY WEBHOOK ==========');
  console.log('Headers:', req.headers);
  console.log('Body:', JSON.stringify(req.body, null, 2));

  const body = req.body;
  const topic = body?.topic;
  const callId = body?.data?.wa_call_id;
  const from = body?.data?.from;
  const opaqueId = body?.data?.biz_opaque_callback_data || body?.data?.opaque_id;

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

      console.log('📞 Call Event:', {
        inboundCallId,
        event,
        direction,
        sdpType,
        from: callerNumber,
        sdpLength: sessionSdp?.length || 0
      });

      // ===== PROCESS INCOMING CALL WITH SDP OFFER =====
      if (event === 'connect' && sdpType === 'offer' && sessionSdp) {
        console.log(`\n[${inboundCallId}] 🚀 PROCESSING WHATSAPP CALL VIA JANUS`);
        console.log(`[${inboundCallId}] Path: WhatsApp → Janus → Asterisk → Vapi`);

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
          
          console.log(`[${inboundCallId}] ✅ CALL BRIDGED SUCCESSFULLY!`);
          console.log(`[${inboundCallId}] 🎉 Bidirectional audio active`);
          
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
          console.error(`[${inboundCallId}] ❌ JANUS BRIDGE FAILED:`, janusError.message);
          
          // Fallback: Generate SDP answer without bridge (for testing)
          if (RTCPeerConnection && RTCSessionDescription) {
            try {
              console.log(`[${inboundCallId}] ⚠️  Attempting fallback SDP answer...`);
              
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

              console.log(`[${inboundCallId}] ⚠️  Returning fallback SDP (no Janus bridge)`);
              
              return res.status(200).json({ 
                ok: true, 
                inboundCallId,
                sdpAnswer: pc.localDescription?.sdp,
                bridgeType: 'fallback',
                janusError: janusError.message,
                warning: 'Call connected but not bridged to Vapi'
              });
              
            } catch (sdpError) {
              console.error(`[${inboundCallId}] ❌ Fallback also failed:`, sdpError.message);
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
        console.log(`\n[${inboundCallId}] 📴 CALL ENDED`);
        
        const janusSession = janusSessions.get(inboundCallId);
        
        if (janusSession) {
          await hangupJanusCall(
            inboundCallId, 
            janusSession.sessionId, 
            janusSession.handleId
          );
          
          const duration = Math.floor((Date.now() - janusSession.startTime.getTime()) / 1000);
          console.log(`[${inboundCallId}] ⏱️ Duration: ${duration}s`);
          
          janusSessions.delete(inboundCallId);
        }
        
        // Also cleanup WebRTC peer connection if exists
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

  // ===== HANDLE OTHER EVENTS =====
  if (topic === 'call.connect') {
    console.log('📞 Call connected:', { from, callId });
  }

  if (topic === 'call.status') {
    console.log('☎️ Call status:', body?.data?.status);
  }

  if (topic === 'call.terminated') {
    console.log('❌ Call terminated:', {
      recording: body?.data?.recording_url,
      transcript: body?.data?.transcript_url
    });
    
    // Cleanup
    if (callId && pcStore.has(callId)) {
      try {
        const pc = pcStore.get(callId);
        pc.close();
        pcStore.delete(callId);
        console.log('🧹 Cleaned up peer connection for', callId);
      } catch (_) {}
    }
    
    if (callId && janusSessions.has(callId)) {
      const session = janusSessions.get(callId);
      await hangupJanusCall(callId, session.sessionId, session.handleId);
      janusSessions.delete(callId);
    }
  }

  // Handle SDP answer from AISensy (for outbound calls)
  try {
    const sdpAnswer = body?.data?.sdp || body?.data?.answer?.sdp || body?.sdp;
    if (sdpAnswer && opaqueId && RTCPeerConnection && RTCSessionDescription) {
      const pc = pcStore.get(opaqueId);
      if (pc) {
        await pc.setRemoteDescription(
          new RTCSessionDescription({ type: 'answer', sdp: sdpAnswer })
        );
        console.log('✅ Remote SDP answer set for', opaqueId);
      }
    }
  } catch (e) {
    console.error('❌ Error handling SDP answer:', e?.message || e);
  }

  return res.status(200).json({ received: true });
}