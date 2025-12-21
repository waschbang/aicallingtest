// // webhook.controller.js - Complete Integration
// import axios from 'axios';
// import { createRequire } from 'module';

// const require = createRequire(import.meta.url);

// let RTCPeerConnection = null;
// let RTCSessionDescription = null;
// try {
//   const wrtc = require('wrtc');
//   RTCPeerConnection = wrtc.RTCPeerConnection;
//   RTCSessionDescription = wrtc.RTCSessionDescription;
// } catch (_) {}

// const pcStore = new Map();

// // Asterisk Configuration (HARDCODED)
// const ASTERISK_HOST = '3.108.237.114';
// const ASTERISK_ARI_PORT = '8088';
// const ASTERISK_ARI_USER = 'asterisk';
// const ASTERISK_ARI_PASS = 'SecurePass123';
// const ASTERISK_ARI_URL = `http://${ASTERISK_HOST}:${ASTERISK_ARI_PORT}/ari`;
// const ASTERISK_AUTH = Buffer.from(`${ASTERISK_ARI_USER}:${ASTERISK_ARI_PASS}`).toString('base64');

// // Hardcoded verification token
// const VERIFY_TOKEN = 'my_secret_verify_token_12345';

// async function waitForIceGatheringComplete(pc, timeoutMs = 2000) {
//   if (!pc || pc.iceGatheringState === 'complete') return;

//   await Promise.race([
//     new Promise((resolve) => {
//       const onState = () => {
//         if (pc.iceGatheringState === 'complete') {
//           try {
//             pc.removeEventListener('icegatheringstatechange', onState);
//           } catch (_) {}
//           resolve();
//         }
//       };
//       pc.addEventListener('icegatheringstatechange', onState);
//       onState();
//     }),
//     new Promise((resolve) => setTimeout(resolve, timeoutMs)),
//   ]);
// }

// export function getVerify(req, res) {
//   const mode = req.query['hub.mode'];
//   const token = req.query['hub.verify_token'];
//   const challenge = req.query['hub.challenge'];

//   if (mode === 'subscribe' && token && token === VERIFY_TOKEN) {
//     return res.status(200).send(challenge);
//   }

//   return res.status(200).json({
//     method: 'GET',
//     path: req.path,
//     headers: req.headers,
//     query: req.query,
//   });
// }

// export async function initiateCall(req, res) {
//   try {
//     const to = req.body?.to;
//     const apiKey = req.body?.apiKey;
//     const projectId = req.body?.projectId;
//     const opaqueId = req.body?.opaqueId || `call-${Date.now()}`;

//     if (!to || !apiKey || !projectId) {
//       return res.status(400).json({ message: 'to, apiKey, projectId required' });
//     }

//     if (!RTCPeerConnection) {
//       return res
//         .status(501)
//         .json({ message: "Server WebRTC not available. Install 'wrtc' to enable." });
//     }

//     const pc = new RTCPeerConnection({
//       iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
//     });
//     pc.addTransceiver('audio', { direction: 'sendrecv' });
//     const offer = await pc.createOffer();
//     await pc.setLocalDescription(offer);

//     pcStore.set(opaqueId, pc);

//     const payload = {
//       to,
//       sdp: pc.localDescription.sdp,
//       biz_opaque_callback_data: opaqueId,
//     };

//     const response = await axios.post(
//       'https://apis.aisensy.com/project-apis/v1/call/initiate',
//       payload,
//       {
//         headers: {
//           'Content-Type': 'application/json',
//           'x-aisensy-project-api-pwd': apiKey,
//           Project: projectId,
//         },
//         timeout: 15000,
//       },
//     );

//     return res.status(200).json({ success: true, opaqueId, result: response.data });
//   } catch (err) {
//     return res.status(500).json({ success: false, error: err?.message || 'Unknown error' });
//   }
// }

// export async function postWebhook(req, res) {
//   console.log('🔔 --- Incoming Webhook ---');
//   console.log('Headers:', req.headers);
//   console.log('Body:', JSON.stringify(req.body, null, 2));

//   const body = req.body;
//   const topic = body?.topic;
//   const callId = body?.data?.wa_call_id;
//   const from = body?.data?.from;
//   const opaqueId = body?.data?.biz_opaque_callback_data || body?.data?.opaque_id;

//   try {
//     // Handle AISensy inbound call with SDP offer
//     const waCalls = body?.entry?.[0]?.changes?.[0]?.value?.calls;
//     if (Array.isArray(waCalls) && waCalls.length > 0) {
//       const first = waCalls[0];
//       const event = first?.event;
//       const direction = first?.direction;
//       const sessionSdp = first?.session?.sdp;
//       const sdpType = first?.session?.sdp_type;
//       const inboundCallId = first?.id;
//       const callerNumber = first?.from;

//       console.log('📞 Call Event:', {
//         inboundCallId,
//         event,
//         direction,
//         sdpType,
//         from: callerNumber,
//         sdpLength: sessionSdp?.length || 0
//       });

//       // Handle incoming WhatsApp call with SDP offer
//       if (event === 'connect' && sdpType === 'offer' && sessionSdp) {
//         console.log('🔄 Processing incoming WhatsApp call...');

//         try {
//           // Step 1: Tell Asterisk to originate call to Vapi via DIALPLAN (not Stasis app)
//           console.log('📞 Triggering Asterisk to call Vapi...');
          
//           const originateResponse = await axios.post(
//             `${ASTERISK_ARI_URL}/channels`,
//             {
//               endpoint: 'Local/s@from-whatsapp',
//               extension: 's',
//               context: 'from-whatsapp',
//               priority: 1,
//               callerId: callerNumber,
//               variables: {
//                 WHATSAPP_CALL_ID: inboundCallId,
//                 CALLER_NUMBER: callerNumber,
//                 WHATSAPP_SDP_OFFER: sessionSdp.substring(0, 500) + '...'
//               }
//             },
//             {
//               headers: {
//                 'Authorization': `Basic ${ASTERISK_AUTH}`,
//                 'Content-Type': 'application/json'
//               },
//               timeout: 15000
//             }
//           );

//           console.log('✅ Asterisk channel created:', originateResponse.data?.id);
//           console.log('🔗 Channel URI:', originateResponse.data?.channel?.name);

//           await new Promise(resolve => setTimeout(resolve, 2000));

//           try {
//             const channelId = originateResponse.data?.id;
//             if (channelId) {
//               const status = await axios.get(`${ASTERISK_ARI_URL}/channels/${channelId}`, {
//                 auth: { username: ASTERISK_ARI_USER, password: ASTERISK_ARI_PASS },
//                 timeout: 15000,
//               });
//               console.log('📡 Channel state:', status.data?.state);
//             } else {
//               console.warn('⚠️  Could not read channel id from originateResponse');
//             }
//           } catch (e) {
//             console.warn('⚠️  Failed to fetch channel state:', e?.message || e);
//           }

//           // Step 2: Generate SDP answer for WhatsApp
//           if (!RTCPeerConnection || !RTCSessionDescription) {
//             console.warn('⚠️  WebRTC not available, returning basic response');
//             return res.status(200).json({ 
//               ok: true, 
//               inboundCallId, 
//               asteriskBridged: true,
//               note: 'WebRTC unavailable for SDP answer'
//             });
//           }

//           const pc = new RTCPeerConnection({
//             iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
//           });

//           // Setup event listeners
//           pc.addEventListener('icegatheringstatechange', () => {
//             console.log('🧊 ICE gathering state:', pc.iceGatheringState);
//           });
//           pc.addEventListener('iceconnectionstatechange', () => {
//             console.log('🔗 ICE connection state:', pc.iceConnectionState);
//           });
//           pc.addEventListener('connectionstatechange', () => {
//             console.log('📡 Peer connection state:', pc.connectionState);
//           });

//           pc.addTransceiver('audio', { direction: 'sendrecv' });
//           pcStore.set(inboundCallId, pc);

//           // Set remote description (WhatsApp's SDP offer)
//           await pc.setRemoteDescription(
//             new RTCSessionDescription({ type: 'offer', sdp: sessionSdp })
//           );

//           // Create answer
//           const answer = await pc.createAnswer();
//           await pc.setLocalDescription(answer);

//           // Wait for ICE gathering
//           await waitForIceGatheringComplete(pc, 2000);

//           const answerSdp = pc.localDescription?.sdp || answer?.sdp;
          
//           console.log('✅ SDP Answer generated');
//           console.log('📊 Answer SDP length:', answerSdp?.length || 0);
//           console.log('📝 Answer SDP preview:', answerSdp?.slice(0, 150));

//           // Return SDP answer to AISensy/WhatsApp
//           return res.status(200).json({ 
//             ok: true, 
//             inboundCallId, 
//             direction, 
//             event, 
//             answerSdp,
//             asteriskBridged: true,
//             asteriskChannel: originateResponse.data?.id
//           });

//         } catch (asteriskError) {
//           console.error('❌ Asterisk bridging failed:', asteriskError.message);
          
//           // Even if Asterisk fails, try to return SDP answer
//           if (RTCPeerConnection && RTCSessionDescription) {
//             try {
//               const pc = new RTCPeerConnection({
//                 iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
//               });
//               pc.addTransceiver('audio', { direction: 'sendrecv' });
//               await pc.setRemoteDescription(
//                 new RTCSessionDescription({ type: 'offer', sdp: sessionSdp })
//               );
//               const answer = await pc.createAnswer();
//               await pc.setLocalDescription(answer);
//               await waitForIceGatheringComplete(pc, 2000);

//               console.log('⚠️  Returning SDP answer without Asterisk bridge');
//               return res.status(200).json({ 
//                 ok: true, 
//                 inboundCallId,
//                 answerSdp: pc.localDescription?.sdp,
//                 asteriskError: asteriskError.message
//               });
//             } catch (sdpError) {
//               console.error('❌ SDP answer generation also failed:', sdpError.message);
//             }
//           }

//           return res.status(500).json({
//             error: 'Failed to bridge call',
//             asteriskError: asteriskError.message
//           });
//         }
//       }
//     }
//   } catch (e) {
//     console.error('❌ Error handling webhook:', e?.message || e);
//   }

//   // Handle other AISensy events
//   if (topic === 'call.connect') {
//     console.log('📞 Call connected:', { from, callId });
//   }

//   if (topic === 'call.status') {
//     console.log('☎️  Call status:', body?.data?.status);
//   }

//   if (topic === 'call.terminated') {
//     console.log('❌ Call terminated:', {
//       recording: body?.data?.recording_url,
//       transcript: body?.data?.transcript_url
//     });
    
//     // Cleanup peer connection
//     if (callId && pcStore.has(callId)) {
//       try {
//         const pc = pcStore.get(callId);
//         pc.close();
//         pcStore.delete(callId);
//         console.log('🧹 Cleaned up peer connection for', callId);
//       } catch (_) {}
//     }
//   }

//   // Handle SDP answer from AISensy (for outbound calls)
//   try {
//     const sdpAnswer = body?.data?.sdp || body?.data?.answer?.sdp || body?.sdp;
//     if (sdpAnswer && opaqueId && RTCPeerConnection && RTCSessionDescription) {
//       const pc = pcStore.get(opaqueId);
//       if (pc) {
//         await pc.setRemoteDescription(
//           new RTCSessionDescription({ type: 'answer', sdp: sdpAnswer })
//         );
//         console.log('✅ Remote SDP answer set for', opaqueId);
//       }
//     }
//   } catch (e) {
//     console.error('❌ Error handling SDP answer:', e?.message || e);
//   }

//   return res.status(200).json({ received: true });
// }