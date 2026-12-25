import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildSenderParameters,
  DISPLAY_MEDIA_CONSTRAINTS,
  isValidRoomCode,
  normalizeRoomCode,
  selectPreferredVideoCodecs,
  type ClientMessage,
  type ServerMessage,
  type SignalPayload,
} from '../lib/castProtocol';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
  iceCandidatePoolSize: 4,
};

export type CastStatus = 'idle' | 'connecting' | 'casting';

export function useScreenCast() {
  const [tvCode, setTvCode] = useState<string>('');
  const [inputCode, setInputCode] = useState<string>('');
  const [castStatus, setCastStatus] = useState<CastStatus>('idle');
  const [activeTargetCode, setActiveTargetCode] = useState<string>('');
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);

  const wsRef = useRef<WebSocket | null>(null);
  const tvCodeRef = useRef<string>('');
  const inputCodeRef = useRef<string>('');
  const codeStatusRef = useRef<'unknown' | 'valid' | 'invalid'>('unknown');
  const activeTargetCodeRef = useRef<string>('');
  const tvPcRef = useRef<RTCPeerConnection | null>(null);
  const senderPcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const tvPendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const senderPendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const isMountedRef = useRef<boolean>(true);
  const reconnectTimerRef = useRef<number | null>(null);

  const sendWs = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const cleanupTvPeer = useCallback(() => {
    if (tvPcRef.current) {
      tvPcRef.current.ontrack = null;
      tvPcRef.current.onicecandidate = null;
      tvPcRef.current.onconnectionstatechange = null;
      tvPcRef.current.close();
      tvPcRef.current = null;
    }
    tvPendingIceRef.current = [];
    setRemoteStream(null);
  }, []);

  const cleanupSenderPeer = useCallback(
    (notifyServer: boolean) => {
      const targetCode = activeTargetCodeRef.current;
      if (notifyServer && targetCode) {
        sendWs({ type: 'leave-room', code: targetCode });
      }
      if (senderPcRef.current) {
        senderPcRef.current.onicecandidate = null;
        senderPcRef.current.onconnectionstatechange = null;
        senderPcRef.current.close();
        senderPcRef.current = null;
      }
      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          track.onended = null;
          track.stop();
        }
        localStreamRef.current = null;
      }
      senderPendingIceRef.current = [];
      activeTargetCodeRef.current = '';
      setActiveTargetCode('');
      setCastStatus('idle');
    },
    [sendWs]
  );

  const createTvPeer = useCallback(
    (roomCode: string) => {
      cleanupTvPeer();
      const pc = new RTCPeerConnection(RTC_CONFIG);
      tvPcRef.current = pc;
      const incomingStream = new MediaStream();

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendWs({
            type: 'signal',
            code: roomCode,
            payload: { kind: 'ice-candidate', candidate: event.candidate.toJSON() },
          });
        }
      };

      pc.ontrack = (event) => {
        const receiver = event.receiver as RTCRtpReceiver & {
          playoutDelayHint?: number;
        };
        if ('playoutDelayHint' in receiver) {
          try {
            receiver.playoutDelayHint = 0;
          } catch {
            // Ignore unsupported playoutDelayHint
          }
        }
        if (event.streams && event.streams[0]) {
          setRemoteStream(event.streams[0]);
        } else {
          incomingStream.addTrack(event.track);
          setRemoteStream(incomingStream);
        }
      };

      pc.onconnectionstatechange = () => {
        if (tvPcRef.current === pc && pc.connectionState === 'failed') {
          cleanupTvPeer();
        }
      };

      return pc;
    },
    [cleanupTvPeer, sendWs]
  );

  const handleTvSignal = useCallback(
    async (roomCode: string, payload: SignalPayload) => {
      if (payload.kind === 'offer') {
        const pc = tvPcRef.current ?? createTvPeer(roomCode);
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        for (const candidate of tvPendingIceRef.current) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        }
        tvPendingIceRef.current = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendWs({
          type: 'signal',
          code: roomCode,
          payload: { kind: 'answer', sdp: answer },
        });
      } else if (payload.kind === 'ice-candidate') {
        const pc = tvPcRef.current;
        if (!pc) return;
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } else {
          tvPendingIceRef.current.push(payload.candidate);
        }
      }
    },
    [createTvPeer, sendWs]
  );

  const handleSenderSignal = useCallback(async (payload: SignalPayload) => {
    const pc = senderPcRef.current;
    if (!pc) return;
    if (payload.kind === 'answer') {
      await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      for (const candidate of senderPendingIceRef.current) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      senderPendingIceRef.current = [];
    } else if (payload.kind === 'ice-candidate') {
      if (pc.remoteDescription) {
        await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
      } else {
        senderPendingIceRef.current.push(payload.candidate);
      }
    }
  }, []);

  const beginNegotiationAsSender = useCallback(
    async (roomCode: string) => {
      const pc = senderPcRef.current;
      if (!pc) return;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendWs({
        type: 'signal',
        code: roomCode,
        payload: { kind: 'offer', sdp: offer },
      });
    },
    [sendWs]
  );

  useEffect(() => {
    isMountedRef.current = true;
    let pingInterval: number | null = null;

    const connect = () => {
      if (!isMountedRef.current) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!isMountedRef.current) return;
        setWsConnected(true);
        ws.send(JSON.stringify({ type: 'register-tv' }));
        if (isValidRoomCode(inputCodeRef.current)) {
          ws.send(JSON.stringify({ type: 'check-code', code: inputCodeRef.current }));
        }
        pingInterval = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20_000);
      };

      ws.onmessage = (event) => {
        if (!isMountedRef.current) return;
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data as string) as ServerMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'tv-registered': {
            tvCodeRef.current = msg.code;
            setTvCode(msg.code);
            break;
          }
          case 'code-status': {
            if (msg.code === inputCodeRef.current) {
              codeStatusRef.current = msg.valid ? 'valid' : 'invalid';
            }
            break;
          }
          case 'sender-joined': {
            if (tvCodeRef.current) {
              createTvPeer(tvCodeRef.current);
            }
            break;
          }
          case 'sender-left': {
            cleanupTvPeer();
            break;
          }
          case 'joined-room': {
            setError(null);
            setCastStatus('casting');
            void beginNegotiationAsSender(msg.code).catch(() => {
              cleanupSenderPeer(true);
              setError('No se pudo iniciar la conexión con la tele.');
            });
            break;
          }
          case 'tv-disconnected': {
            cleanupSenderPeer(false);
            setError('La tele se ha desconectado.');
            break;
          }
          case 'signal': {
            if (msg.code === tvCodeRef.current) {
              void handleTvSignal(msg.code, msg.payload).catch(() => {
                cleanupTvPeer();
              });
            } else if (msg.code === activeTargetCodeRef.current) {
              void handleSenderSignal(msg.payload).catch(() => {
                cleanupSenderPeer(true);
                setError('Se perdió la conexión de vídeo.');
              });
            }
            break;
          }
          case 'error': {
            if (activeTargetCodeRef.current) {
              cleanupSenderPeer(false);
            }
            setError(msg.message);
            break;
          }
        }
      };

      ws.onclose = () => {
        if (pingInterval !== null) {
          clearInterval(pingInterval);
          pingInterval = null;
        }
        if (!isMountedRef.current) return;
        setWsConnected(false);
        reconnectTimerRef.current = window.setTimeout(connect, 1500);
      };
    };

    connect();

    return () => {
      isMountedRef.current = false;
      if (pingInterval !== null) clearInterval(pingInterval);
      if (reconnectTimerRef.current !== null) clearTimeout(reconnectTimerRef.current);
      cleanupTvPeer();
      cleanupSenderPeer(false);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [
    beginNegotiationAsSender,
    cleanupSenderPeer,
    cleanupTvPeer,
    createTvPeer,
    handleSenderSignal,
    handleTvSignal,
  ]);

  const updateInputCode = useCallback(
    (value: string) => {
      const normalized = normalizeRoomCode(value);
      inputCodeRef.current = normalized;
      setInputCode(normalized);
      codeStatusRef.current = 'unknown';
      setError(null);
      if (isValidRoomCode(normalized)) {
        sendWs({ type: 'check-code', code: normalized });
      }
    },
    [sendWs]
  );

  const stopCasting = useCallback(() => {
    cleanupSenderPeer(true);
    setError(null);
  }, [cleanupSenderPeer]);

  const startCasting = useCallback(async () => {
    const code = normalizeRoomCode(inputCode);
    if (!isValidRoomCode(code)) {
      setError('Introduce el código de 6 dígitos que aparece en tu tele.');
      return;
    }
    if (code === tvCodeRef.current) {
      setError('Ese código pertenece a esta misma pantalla. Introduce el de tu tele.');
      return;
    }
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setError('Sin conexión con el servidor. Espera un segundo e inténtalo de nuevo.');
      return;
    }
    if (codeStatusRef.current === 'invalid') {
      setError('Código no encontrado. Comprueba el código de tu tele.');
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError('Este navegador no permite compartir pantalla.');
      return;
    }

    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(DISPLAY_MEDIA_CONSTRAINTS);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name !== 'AbortError' && name !== 'NotAllowedError') {
        setError('No se pudo capturar la pantalla.');
      }
      return;
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      if ('contentHint' in videoTrack) {
        videoTrack.contentHint = 'motion';
      }
      try {
        await videoTrack.applyConstraints({
          width: { ideal: 1920, max: 1920 },
          height: { ideal: 1080, max: 1080 },
          frameRate: { ideal: 60, max: 60 },
        });
      } catch {
        // Keep browser-granted track settings if exact constraints aren't supported
      }
      videoTrack.onended = () => {
        cleanupSenderPeer(true);
      };
    }

    localStreamRef.current = stream;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    senderPcRef.current = pc;
    activeTargetCodeRef.current = code;
    setActiveTargetCode(code);
    setCastStatus('connecting');

    pc.onicecandidate = (event) => {
      if (event.candidate && activeTargetCodeRef.current) {
        sendWs({
          type: 'signal',
          code: activeTargetCodeRef.current,
          payload: { kind: 'ice-candidate', candidate: event.candidate.toJSON() },
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        cleanupSenderPeer(true);
        setError('La conexión con la tele falló. Inténtalo de nuevo.');
      }
    };

    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      if (track.kind === 'video') {
        const transceiver = pc
          .getTransceivers()
          .find((item) => item.sender === sender);
        if (transceiver && typeof transceiver.setCodecPreferences === 'function') {
          try {
            const capabilities = RTCRtpSender.getCapabilities?.('video');
            if (capabilities?.codecs?.length) {
              transceiver.setCodecPreferences(
                selectPreferredVideoCodecs(capabilities.codecs)
              );
            }
          } catch {
            // Browser manages codec selection if explicit ordering is rejected
          }
        }
        try {
          const currentParams = sender.getParameters();
          await sender.setParameters(buildSenderParameters(currentParams));
        } catch {
          // Proceed with browser defaults if setParameters rejects
        }
      }
    }

    sendWs({ type: 'join-room', code });
  }, [cleanupSenderPeer, inputCode, sendWs]);

  return {
    tvCode,
    inputCode,
    castStatus,
    activeTargetCode,
    remoteStream,
    error,
    wsConnected,
    updateInputCode,
    startCasting,
    stopCasting,
  };
}
