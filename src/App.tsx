import { useCallback, useEffect, useRef, useState } from 'react';

interface PeerError {
  type: string;
  message?: string;
}

interface PeerDataConnection {
  on(event: 'open' | 'close', cb: () => void): void;
  on(event: 'data', cb: (data: unknown) => void): void;
  on(event: 'error', cb: (err: PeerError) => void): void;
  send(data: unknown): void;
  close(): void;
}

interface PeerMediaCallOptions {
  sdpTransform?: (sdp: string) => string;
}

interface PeerMediaConnection {
  peerConnection?: RTCPeerConnection;
  answer(stream?: MediaStream, options?: PeerMediaCallOptions): void;
  on(event: 'stream', cb: (remoteStream: MediaStream) => void): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'error', cb: (err: PeerError) => void): void;
  close(): void;
}

interface PeerInstance {
  id: string;
  destroyed: boolean;
  disconnected: boolean;
  on(event: 'open', cb: (id: string) => void): void;
  on(event: 'call', cb: (call: PeerMediaConnection) => void): void;
  on(event: 'connection', cb: (conn: PeerDataConnection) => void): void;
  on(event: 'disconnected', cb: () => void): void;
  on(event: 'error', cb: (err: PeerError) => void): void;
  call(peerId: string, stream: MediaStream, options?: PeerMediaCallOptions): PeerMediaConnection;
  connect(peerId: string, options?: { reliable?: boolean }): PeerDataConnection;
  reconnect(): void;
  destroy(): void;
}

interface PeerOptions {
  debug?: number;
  config?: RTCConfiguration;
}

type PeerConstructor = new (id?: string, options?: PeerOptions) => PeerInstance;

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

interface VideoWithWebkit extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
}

interface CustomTurnConfig {
  url: string;
  username: string;
  credential: string;
}

interface StreamStats {
  width: number;
  height: number;
  fps: number;
  mbps: number;
  route: string;
}

declare global {
  interface Window {
    Peer?: PeerConstructor;
  }
}

const PEER_PREFIX = 'screencast-tv-';
const TURN_STORAGE_KEY = 'screencast_custom_turn_v1';

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/**
 * Opcional pero muy recomendado para conectar entre distintos Wi-Fi o datos 4G/5G:
 * pega aquí tus credenciales TURN de Cloudflare Realtime o Metered.ca.
 */
const STATIC_TURN_SERVERS: RTCIceServer[] = [];

type QualityPresetId =
  | '1080p60-nitido'
  | '1080p60-ultra'
  | '1080p60-fluido'
  | 'native-60';

interface QualityPreset {
  id: QualityPresetId;
  label: string;
  hint: string;
  maxWidth: number;
  maxHeight: number;
  maxBitrate: number;
  startBitrateKbps: number;
  minBitrateKbps: number;
  maxFps: number;
  preferCodec: 'H264' | 'VP9';
  degradation: 'maintain-resolution' | 'maintain-framerate';
  contentHint: 'detail' | 'motion';
}

const QUALITY_PRESETS: QualityPreset[] = [
  {
    id: '1080p60-nitido',
    label: '1080p · 60 fps Nítido (Recomendado)',
    hint: 'H.264 · 4–16 Mbps (texto y escritorio ultra claros)',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 16_000_000,
    startBitrateKbps: 10_000,
    minBitrateKbps: 4_000,
    maxFps: 60,
    preferCodec: 'H264',
    degradation: 'maintain-resolution',
    contentHint: 'detail',
  },
  {
    id: '1080p60-ultra',
    label: '1080p · 60 fps Ultra Texto',
    hint: 'VP9 · 6–20 Mbps (máxima nitidez en PC/fibra)',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 20_000_000,
    startBitrateKbps: 14_000,
    minBitrateKbps: 6_000,
    maxFps: 60,
    preferCodec: 'VP9',
    degradation: 'maintain-resolution',
    contentHint: 'detail',
  },
  {
    id: '1080p60-fluido',
    label: '1080p · 60 fps Juegos / Vídeo',
    hint: 'H.264 · 4–16 Mbps (prioriza fluidez sobre texto)',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 16_000_000,
    startBitrateKbps: 10_000,
    minBitrateKbps: 4_000,
    maxFps: 60,
    preferCodec: 'H264',
    degradation: 'maintain-framerate',
    contentHint: 'motion',
  },
  {
    id: 'native-60',
    label: 'Máxima / Nativa · 60 fps',
    hint: 'Hasta 4K · 6–25 Mbps (PC ↔ PC)',
    maxWidth: 3840,
    maxHeight: 2160,
    maxBitrate: 25_000_000,
    startBitrateKbps: 16_000,
    minBitrateKbps: 6_000,
    maxFps: 60,
    preferCodec: 'H264',
    degradation: 'maintain-resolution',
    contentHint: 'detail',
  },
];

type TvStatus = 'loading' | 'ready' | 'receiving' | 'error';
type PcStatus = 'idle' | 'connecting' | 'retrying' | 'sharing' | 'error';
type MobileTab = 'receive' | 'share';

function generateSixDigitCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function loadCustomTurn(): CustomTurnConfig {
  try {
    const raw = window.localStorage.getItem(TURN_STORAGE_KEY);
    if (!raw) return { url: '', username: '', credential: '' };
    const parsed = JSON.parse(raw) as Partial<CustomTurnConfig>;
    return {
      url: typeof parsed.url === 'string' ? parsed.url : '',
      username: typeof parsed.username === 'string' ? parsed.username : '',
      credential: typeof parsed.credential === 'string' ? parsed.credential : '',
    };
  } catch {
    return { url: '', username: '', credential: '' };
  }
}

function saveCustomTurn(cfg: CustomTurnConfig): void {
  try {
    if (!cfg.url.trim()) {
      window.localStorage.removeItem(TURN_STORAGE_KEY);
    } else {
      window.localStorage.setItem(TURN_STORAGE_KEY, JSON.stringify(cfg));
    }
  } catch {
    // Ignorar si el navegador bloquea localStorage
  }
}

function buildIceServers(custom: CustomTurnConfig): RTCIceServer[] {
  const servers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS, ...STATIC_TURN_SERVERS];
  const url = custom.url.trim();
  if (url) {
    const urls = url
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length > 0) {
      servers.push({
        urls: urls.length === 1 ? urls[0] : urls,
        username: custom.username.trim() || undefined,
        credential: custom.credential.trim() || undefined,
      });
    }
  }
  return servers;
}

function hasTurnConfigured(custom: CustomTurnConfig): boolean {
  return STATIC_TURN_SERVERS.length > 0 || custom.url.trim().length > 0;
}

function readInitialCodeFromUrl(): string {
  try {
    const param = new URLSearchParams(window.location.search).get('code');
    if (!param) return '';
    return param.replace(/\D/g, '').slice(0, 6);
  } catch {
    return '';
  }
}

function waitForPeerJs(timeoutMs = 12000): Promise<PeerConstructor> {
  return new Promise((resolve, reject) => {
    if (window.Peer) {
      resolve(window.Peer);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      if (window.Peer) {
        window.clearInterval(timer);
        resolve(window.Peer);
      } else if (Date.now() - start >= timeoutMs) {
        window.clearInterval(timer);
        reject(new Error('No se pudo cargar PeerJS. Revisa tu conexión o bloqueador de anuncios.'));
      }
    }, 100);
  });
}

function boostVideoSdp(
  sdp: string,
  maxKbps: number,
  startKbps: number,
  minKbps: number,
  withGoogleParams = true,
): string {
  try {
    const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
    const lines = sdp.split(eol);
    const out: string[] = [];
    const videoPts = new Set<string>();

    let scanningVideo = false;
    for (const line of lines) {
      if (line.startsWith('m=')) {
        scanningVideo = line.startsWith('m=video ');
        continue;
      }
      if (scanningVideo) {
        const match = line.match(/^a=rtpmap:(\d+)\s+(VP8|VP9|H264|AV1)\/90000/i);
        if (match) videoPts.add(match[1]);
      }
    }

    let inVideo = false;
    let bandwidthAdded = false;

    for (const line of lines) {
      if (line.startsWith('m=')) {
        inVideo = line.startsWith('m=video ');
        bandwidthAdded = false;
        out.push(line);
        continue;
      }
      if (inVideo) {
        if (line.startsWith('b=AS:') || line.startsWith('b=TIAS:')) {
          continue;
        }
        if (line.startsWith('c=IN ') && !bandwidthAdded) {
          out.push(line);
          out.push(`b=AS:${maxKbps}`);
          bandwidthAdded = true;
          continue;
        }
        if (withGoogleParams) {
          const fmtp = line.match(/^a=fmtp:(\d+)\s+(.+)$/);
          if (fmtp && videoPts.has(fmtp[1])) {
            const cleaned = fmtp[2]
              .replace(/;?\s*x-google-(min|max|start)-bitrate=\d+/g, '')
              .replace(/;\s*$/, '')
              .replace(/^\s*;\s*/, '');
            const sep = cleaned ? ';' : '';
            out.push(
              `a=fmtp:${fmtp[1]} ${cleaned}${sep}x-google-min-bitrate=${minKbps};x-google-start-bitrate=${startKbps};x-google-max-bitrate=${maxKbps}`,
            );
            continue;
          }
        }
      }
      out.push(line);
    }

    return out.join(eol);
  } catch {
    return sdp;
  }
}

function applyCodecPreference(pc: RTCPeerConnection, prefer: 'H264' | 'VP9'): void {
  try {
    if (typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) return;
    const caps = RTCRtpSender.getCapabilities('video');
    if (!caps?.codecs?.length) return;

    const targetMime = `video/${prefer}`.toLowerCase();
    const preferred = caps.codecs.filter((c) => c.mimeType.toLowerCase() === targetMime);
    if (preferred.length === 0) return;

    const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== targetMime);
    const reordered = [...preferred, ...rest];

    pc.getTransceivers().forEach((transceiver) => {
      if (
        transceiver.sender.track?.kind === 'video' &&
        typeof transceiver.setCodecPreferences === 'function'
      ) {
        transceiver.setCodecPreferences(reordered);
      }
    });
  } catch {
    // Algunos navegadores no permiten reordenar códecs manualmente
  }
}

async function tuneVideoSender(pc: RTCPeerConnection, preset: QualityPreset): Promise<void> {
  try {
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) return;
    const params = sender.getParameters() as RTCRtpSendParameters & {
      degradationPreference?: 'maintain-framerate' | 'maintain-resolution' | 'balanced';
    };
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = preset.maxBitrate;
    params.encodings[0].maxFramerate = preset.maxFps;
    params.encodings[0].scaleResolutionDownBy = 1;
    params.encodings[0].priority = 'high';
    params.degradationPreference = preset.degradation;
    await sender.setParameters(params);
  } catch {
    // Ignorar si el navegador limita setParameters
  }
}

function mapRouteLabel(localType?: string, remoteType?: string): string {
  if (localType === 'relay' || remoteType === 'relay') return 'Relay TURN';
  if (localType === 'host' && remoteType === 'host') return 'Red local P2P';
  if (localType || remoteType) return 'Directo P2P';
  return 'Conectando';
}

export function App() {
  const initialUrlCode = useRef<string>(readInitialCodeFromUrl()).current;

  const [mobileTab, setMobileTab] = useState<MobileTab>(initialUrlCode ? 'share' : 'receive');

  const [turnConfig, setTurnConfig] = useState<CustomTurnConfig>(() => loadCustomTurn());
  const [showTurnPanel, setShowTurnPanel] = useState<boolean>(false);
  const [turnDraft, setTurnDraft] = useState<CustomTurnConfig>(() => loadCustomTurn());
  const turnActive = hasTurnConfigured(turnConfig);

  const [tvCode, setTvCode] = useState<string>('');
  const [tvStatus, setTvStatus] = useState<TvStatus>('loading');
  const [tvError, setTvError] = useState<string>('');
  const [tvRetry, setTvRetry] = useState<number>(0);
  const [linkCopied, setLinkCopied] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [showStats, setShowStats] = useState<boolean>(true);
  const [stats, setStats] = useState<StreamStats | null>(null);

  const [inputCode, setInputCode] = useState<string>(initialUrlCode);
  const [qualityId, setQualityId] = useState<QualityPresetId>('1080p60-nitido');
  const [includeAudio, setIncludeAudio] = useState<boolean>(true);
  const [pcStatus, setPcStatus] = useState<PcStatus>('idle');
  const [pcError, setPcError] = useState<string>('');
  const [pcRoute, setPcRoute] = useState<string>('');

  const tvPeerRef = useRef<PeerInstance | null>(null);
  const tvCallRef = useRef<PeerMediaConnection | null>(null);
  const tvConnRef = useRef<PeerDataConnection | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);

  const pcPeerRef = useRef<PeerInstance | null>(null);
  const pcCallRef = useRef<PeerMediaConnection | null>(null);
  const pcConnRef = useRef<PeerDataConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pcRetryTimerRef = useRef<number | null>(null);
  const pcTuneTimerRef = useRef<number | null>(null);

  const videoRef = useRef<VideoWithWebkit | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);

  const supportsScreenCapture =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (lock) {
      lock.release().catch(() => {});
    }
  }, []);

  const clearTvSession = useCallback(
    (notifyPc = false) => {
      if (notifyPc && tvConnRef.current) {
        try {
          tvConnRef.current.send({ type: 'tv-closed' });
        } catch {
          // Ignorar
        }
      }
      if (tvCallRef.current) {
        tvCallRef.current.close();
        tvCallRef.current = null;
      }
      if (tvConnRef.current) {
        tvConnRef.current.close();
        tvConnRef.current = null;
      }
      remoteStreamRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setStats(null);
      releaseWakeLock();
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      setTvStatus((prev) => (prev === 'receiving' ? 'ready' : prev));
    },
    [releaseWakeLock],
  );

  const stopSharing = useCallback((notifyTv = true) => {
    if (pcRetryTimerRef.current !== null) {
      window.clearTimeout(pcRetryTimerRef.current);
      pcRetryTimerRef.current = null;
    }
    if (pcTuneTimerRef.current !== null) {
      window.clearTimeout(pcTuneTimerRef.current);
      pcTuneTimerRef.current = null;
    }

    const oldConn = pcConnRef.current;
    const oldCall = pcCallRef.current;
    const oldPeer = pcPeerRef.current;
    const oldStream = localStreamRef.current;

    pcConnRef.current = null;
    pcCallRef.current = null;
    pcPeerRef.current = null;
    localStreamRef.current = null;

    if (notifyTv && oldConn) {
      try {
        oldConn.send({ type: 'stop' });
      } catch {
        // Ignorar
      }
    }

    if (oldStream) {
      oldStream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
    }

    if (oldCall) {
      oldCall.close();
    }

    if (oldConn || oldPeer) {
      window.setTimeout(
        () => {
          oldConn?.close();
          if (oldPeer && !oldPeer.destroyed) {
            oldPeer.destroy();
          }
        },
        notifyTv ? 150 : 0,
      );
    }

    setPcStatus('idle');
    setPcError('');
    setPcRoute('');
  }, []);

  // Modo receptor (TV, PC y móvil)
  useEffect(() => {
    let cancelled = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    setTvStatus('loading');
    setTvError('');
    setTvCode('');

    const initTvPeer = async () => {
      try {
        const PeerCtor = await waitForPeerJs();
        if (cancelled) return;

        const iceServers = buildIceServers(turnConfig);

        const attachRemoteStream = (incoming: MediaStream, call: PeerMediaConnection) => {
          if (cancelled || tvCallRef.current !== call) return;
          if (!remoteStreamRef.current) {
            remoteStreamRef.current = new MediaStream();
          }
          const target = remoteStreamRef.current;
          incoming.getTracks().forEach((track) => {
            if (!target.getTracks().some((t) => t.id === track.id)) {
              target.addTrack(track);
            }
            if (track.kind === 'video') {
              track.onended = () => {
                if (tvCallRef.current === call) {
                  clearTvSession(false);
                }
              };
            }
          });
          setTvStatus('receiving');
          if (videoRef.current && videoRef.current.srcObject !== target) {
            videoRef.current.srcObject = target;
            videoRef.current.play().catch(() => {});
          }
        };

        const createWithCode = () => {
          if (cancelled) return;
          const candidateCode = generateSixDigitCode();
          const peer = new PeerCtor(PEER_PREFIX + candidateCode, {
            config: { iceServers },
          });
          tvPeerRef.current = peer;

          peer.on('open', () => {
            if (cancelled) {
              peer.destroy();
              return;
            }
            setTvCode(candidateCode);
            setTvStatus('ready');
            setTvError('');
          });

          peer.on('connection', (conn) => {
            if (tvConnRef.current && tvConnRef.current !== conn) {
              tvConnRef.current.close();
            }
            tvConnRef.current = conn;
            conn.on('data', (data) => {
              if (
                typeof data === 'object' &&
                data !== null &&
                'type' in data &&
                (data as { type: unknown }).type === 'stop'
              ) {
                clearTvSession(false);
              }
            });
            conn.on('close', () => {
              if (tvConnRef.current === conn) {
                tvConnRef.current = null;
              }
            });
          });

          peer.on('call', (call) => {
            if (tvCallRef.current && tvCallRef.current !== call) {
              tvCallRef.current.close();
            }
            tvCallRef.current = call;
            remoteStreamRef.current = null;
            setIsMuted(true);

            // Solo elevamos b=AS en la respuesta para mantener compatibilidad total en Smart TV
            call.answer(undefined, {
              sdpTransform: (sdp) => boostVideoSdp(sdp, 25_000, 10_000, 4_000, false),
            });

            call.on('stream', (stream) => {
              attachRemoteStream(stream, call);
            });

            const pc = call.peerConnection;
            if (pc) {
              pc.addEventListener('track', (ev) => {
                if (ev.streams && ev.streams[0]) {
                  attachRemoteStream(ev.streams[0], call);
                } else if (ev.track) {
                  attachRemoteStream(new MediaStream([ev.track]), call);
                }
              });

              pc.addEventListener('connectionstatechange', () => {
                if (
                  tvCallRef.current === call &&
                  (pc.connectionState === 'failed' || pc.connectionState === 'closed')
                ) {
                  clearTvSession(false);
                }
              });
            }

            call.on('close', () => {
              if (tvCallRef.current === call) {
                clearTvSession(false);
              }
            });

            call.on('error', () => {
              if (tvCallRef.current === call) {
                clearTvSession(false);
              }
            });
          });

          peer.on('disconnected', () => {
            if (cancelled || peer.destroyed) return;
            reconnectTimer = window.setTimeout(() => {
              if (!cancelled && !peer.destroyed && peer.disconnected) {
                peer.reconnect();
              }
            }, 1500);
          });

          peer.on('error', (err) => {
            if (cancelled) return;
            if (err.type === 'unavailable-id' && attempts < 6) {
              attempts += 1;
              peer.destroy();
              createWithCode();
              return;
            }
            if (
              err.type === 'network' ||
              err.type === 'server-error' ||
              err.type === 'socket-error' ||
              err.type === 'ssl-unavailable'
            ) {
              setTvError('Sin conexión con el servidor de códigos. Pulsa Reintentar.');
              setTvStatus('error');
            }
          });
        };

        createWithCode();
      } catch (err) {
        if (!cancelled) {
          setTvError(err instanceof Error ? err.message : 'Error al iniciar la recepción.');
          setTvStatus('error');
        }
      }
    };

    void initTvPeer();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      clearTvSession(false);
      if (tvPeerRef.current) {
        tvPeerRef.current.destroy();
        tvPeerRef.current = null;
      }
    };
  }, [tvRetry, turnConfig, clearTvSession]);

  useEffect(() => {
    const video = videoRef.current;
    if (tvStatus !== 'receiving' || !video || !remoteStreamRef.current) return;
    video.srcObject = remoteStreamRef.current;
    video.muted = isMuted;
    video.play().catch(() => {
      setIsMuted(true);
      video.muted = true;
      video.play().catch(() => {});
    });

    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
    };
    if (nav.wakeLock && !wakeLockRef.current) {
      nav.wakeLock
        .request('screen')
        .then((sentinel) => {
          wakeLockRef.current = sentinel;
        })
        .catch(() => {});
    }
  }, [tvStatus, isMuted]);

  useEffect(() => {
    if (tvStatus !== 'receiving') return;
    let prevBytes = 0;
    let prevTs = 0;

    const interval = window.setInterval(async () => {
      const pc = tvCallRef.current?.peerConnection;
      if (!pc) return;
      try {
        const report = await pc.getStats();
        let width = 0;
        let height = 0;
        let fps = 0;
        let mbps = 0;
        let localId = '';
        let remoteId = '';
        const candidates = new Map<string, string>();

        report.forEach((stat) => {
          const item = stat as unknown as Record<string, unknown>;
          if (item.type === 'inbound-rtp' && item.kind === 'video') {
            width = Number(item.frameWidth || 0);
            height = Number(item.frameHeight || 0);
            fps = Math.round(Number(item.framesPerSecond || 0));
            const bytes = Number(item.bytesReceived || 0);
            const ts = Number(item.timestamp || 0);
            if (prevTs > 0 && ts > prevTs && bytes >= prevBytes) {
              mbps = ((bytes - prevBytes) * 8) / ((ts - prevTs) / 1000) / 1_000_000;
            }
            prevBytes = bytes;
            prevTs = ts;
          } else if (
            item.type === 'candidate-pair' &&
            item.state === 'succeeded' &&
            (item.nominated === true || !localId)
          ) {
            localId = String(item.localCandidateId || '');
            remoteId = String(item.remoteCandidateId || '');
          } else if (item.type === 'local-candidate' || item.type === 'remote-candidate') {
            candidates.set(String(item.id || ''), String(item.candidateType || ''));
          }
        });

        setStats({
          width,
          height,
          fps,
          mbps: Number(mbps.toFixed(1)),
          route: mapRouteLabel(candidates.get(localId), candidates.get(remoteId)),
        });
      } catch {
        // Ignorar si se está cerrando
      }
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [tvStatus]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, []);

  useEffect(() => {
    return () => {
      stopSharing(false);
      releaseWakeLock();
    };
  }, [stopSharing, releaseWakeLock]);

  const handleSaveTurn = () => {
    saveCustomTurn(turnDraft);
    setTurnConfig({ ...turnDraft });
    setShowTurnPanel(false);
  };

  const handleClearTurn = () => {
    const empty = { url: '', username: '', credential: '' };
    setTurnDraft(empty);
    saveCustomTurn(empty);
    setTurnConfig(empty);
    setShowTurnPanel(false);
  };

  const handleCopyLink = async () => {
    if (!tvCode) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?code=${tvCode}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      window.prompt('Copia este enlace para abrirlo en el ordenador:', shareUrl);
    }
  };

  const handleStartSharing = async () => {
    const cleanCode = inputCode.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setPcStatus('error');
      setPcError('Introduce un código válido de 6 dígitos.');
      return;
    }

    if (!supportsScreenCapture) {
      setPcStatus('error');
      setPcError('Este navegador no permite compartir pantalla (usa Chrome, Edge o Firefox en PC).');
      return;
    }

    const preset = QUALITY_PRESETS.find((p) => p.id === qualityId) ?? QUALITY_PRESETS[0];

    stopSharing(false);
    setPcError('');
    setPcRoute('');

    let stream: MediaStream;
    try {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: preset.maxWidth, max: preset.maxWidth },
            height: { ideal: preset.maxHeight, max: preset.maxHeight },
            frameRate: { ideal: preset.maxFps, max: preset.maxFps },
          },
          audio: includeAudio
            ? {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
              }
            : false,
        });
      } catch (firstErr) {
        const name = firstErr instanceof DOMException ? firstErr.name : '';
        if (!includeAudio || name === 'NotAllowedError' || name === 'AbortError') {
          throw firstErr;
        }
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: preset.maxWidth, max: preset.maxWidth },
            height: { ideal: preset.maxHeight, max: preset.maxHeight },
            frameRate: { ideal: preset.maxFps, max: preset.maxFps },
          },
          audio: false,
        });
      }
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setPcStatus('idle');
        setPcError('');
      } else {
        setPcStatus('error');
        setPcError('No se pudo capturar la pantalla. Vuelve a intentarlo.');
      }
      return;
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      (videoTrack as MediaStreamTrack & { contentHint?: string }).contentHint =
        preset.contentHint;
      videoTrack.onended = () => {
        stopSharing(true);
      };
    }

    localStreamRef.current = stream;
    setPcStatus('connecting');

    try {
      const PeerCtor = await waitForPeerJs();
      const targetId = PEER_PREFIX + cleanCode;
      const senderPeer = new PeerCtor(undefined, {
        config: { iceServers: buildIceServers(turnConfig) },
      });
      pcPeerRef.current = senderPeer;

      senderPeer.on('open', () => {
        if (pcPeerRef.current !== senderPeer) {
          senderPeer.destroy();
          return;
        }

        const maxKbps = Math.round(preset.maxBitrate / 1000);
        const call = senderPeer.call(targetId, stream, {
          sdpTransform: (sdp) =>
            boostVideoSdp(sdp, maxKbps, preset.startBitrateKbps, preset.minBitrateKbps, true),
        });
        pcCallRef.current = call;

        const pc = call.peerConnection;
        if (pc) {
          applyCodecPreference(pc, preset.preferCodec);

          let iceRestarted = false;
          let connectOpened = false;

          const openControlChannel = () => {
            if (connectOpened || pcPeerRef.current !== senderPeer) return;
            connectOpened = true;
            try {
              const dataConn = senderPeer.connect(targetId, { reliable: true });
              pcConnRef.current = dataConn;
              dataConn.on('data', (data) => {
                if (
                  typeof data === 'object' &&
                  data !== null &&
                  'type' in data &&
                  (data as { type: unknown }).type === 'tv-closed'
                ) {
                  stopSharing(false);
                }
              });
              dataConn.on('error', () => {
                // Canal opcional; nunca interrumpe el vídeo
              });
            } catch {
              // Ignorar
            }
          };

          const updateSenderRoute = async () => {
            try {
              const report = await pc.getStats();
              let localId = '';
              let remoteId = '';
              const candidates = new Map<string, string>();
              report.forEach((stat) => {
                const item = stat as unknown as Record<string, unknown>;
                if (
                  item.type === 'candidate-pair' &&
                  item.state === 'succeeded' &&
                  (item.nominated === true || !localId)
                ) {
                  localId = String(item.localCandidateId || '');
                  remoteId = String(item.remoteCandidateId || '');
                } else if (item.type === 'local-candidate' || item.type === 'remote-candidate') {
                  candidates.set(String(item.id || ''), String(item.candidateType || ''));
                }
              });
              setPcRoute(mapRouteLabel(candidates.get(localId), candidates.get(remoteId)));
            } catch {
              // Ignorar
            }
          };

          const checkState = () => {
            if (pcCallRef.current !== call) return;
            const connected =
              pc.connectionState === 'connected' ||
              pc.iceConnectionState === 'connected' ||
              pc.iceConnectionState === 'completed';

            if (connected) {
              if (pcRetryTimerRef.current !== null) {
                window.clearTimeout(pcRetryTimerRef.current);
                pcRetryTimerRef.current = null;
              }
              setPcStatus('sharing');
              void tuneVideoSender(pc, preset);
              // Reaplicar tras estabilizarse la conexión en Chromium
              if (pcTuneTimerRef.current !== null) {
                window.clearTimeout(pcTuneTimerRef.current);
              }
              pcTuneTimerRef.current = window.setTimeout(() => {
                if (pcCallRef.current === call) {
                  void tuneVideoSender(pc, preset);
                }
              }, 1500);
              void updateSenderRoute();
              openControlChannel();
              return;
            }

            if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') {
              if (!iceRestarted && typeof pc.restartIce === 'function') {
                iceRestarted = true;
                setPcStatus('retrying');
                pc.restartIce();
                pcRetryTimerRef.current = window.setTimeout(() => {
                  if (
                    pcCallRef.current === call &&
                    pc.connectionState !== 'connected' &&
                    pc.iceConnectionState !== 'connected' &&
                    pc.iceConnectionState !== 'completed'
                  ) {
                    const hadTurn = hasTurnConfigured(turnConfig);
                    stopSharing(false);
                    setPcStatus('error');
                    setPcError(
                      hadTurn
                        ? 'Falló el vídeo incluso usando TURN. Revisa usuario/URL de TURN o si hay VPN/extensión bloqueando WebRTC.'
                        : 'El router, Wi-Fi o una extensión bloqueó el P2P directo. Desactiva bloqueadores para esta web o añade TURN en «Red / TURN».',
                    );
                  }
                }, 7000);
                return;
              }

              const hadTurn = hasTurnConfigured(turnConfig);
              stopSharing(false);
              setPcStatus('error');
              setPcError(
                hadTurn
                  ? 'Falló el vídeo incluso usando TURN. Revisa tus credenciales TURN o VPN.'
                  : 'El router, Wi-Fi o una extensión bloqueó el P2P directo. Desactiva bloqueadores para esta web o añade TURN en «Red / TURN».',
              );
            }
          };

          pc.addEventListener('connectionstatechange', checkState);
          pc.addEventListener('iceconnectionstatechange', checkState);
        }

        call.on('close', () => {
          if (pcCallRef.current === call) {
            stopSharing(false);
          }
        });

        call.on('error', () => {
          if (pcCallRef.current === call) {
            stopSharing(false);
            setPcStatus('error');
            setPcError('Se perdió la conexión con la pantalla receptora.');
          }
        });
      });

      senderPeer.on('error', (err) => {
        if (pcPeerRef.current !== senderPeer) return;
        stopSharing(false);
        setPcStatus('error');
        if (err.type === 'peer-unavailable') {
          setPcError('No se encontró ninguna pantalla con ese código. Comprueba que la web siga abierta allí.');
        } else if (err.type === 'webrtc') {
          setPcError('WebRTC está bloqueado en este navegador o por una extensión/VPN.');
        } else {
          setPcError('Error de señalización con PeerJS. Espera un segundo e inténtalo de nuevo.');
        }
      });
    } catch (err) {
      stopSharing(false);
      setPcStatus('error');
      setPcError(err instanceof Error ? err.message : 'No se pudo iniciar la transmisión.');
    }
  };

  const toggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted = nextMuted;
      if (!nextMuted) {
        videoRef.current.play().catch(() => {});
      }
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    const container = videoContainerRef.current;
    const video = videoRef.current;
    if (container?.requestFullscreen) {
      container.requestFullscreen().catch(() => {
        video?.webkitEnterFullscreen?.();
      });
    } else {
      video?.webkitEnterFullscreen?.();
    }
  };

  if (tvStatus === 'receiving') {
    return (
      <div
        ref={videoContainerRef}
        className="relative h-screen w-screen overflow-hidden bg-black select-none"
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isMuted}
          className={`h-full w-full ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
        />

        {showStats && stats && (
          <div className="fixed top-4 left-4 rounded-xl border border-white/15 bg-black/75 px-3 py-2 font-mono text-xs text-slate-200 backdrop-blur-md">
            <span>
              {stats.width > 0 ? `${stats.width}×${stats.height}` : 'Esperando vídeo'} · {stats.fps} fps · {stats.mbps} Mbps · {stats.route}
            </span>
          </div>
        )}

        <div className="fixed right-4 bottom-4 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-white/15 bg-black/75 p-2 backdrop-blur-md">
          <button
            type="button"
            onClick={toggleMute}
            className="rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/20 sm:text-sm"
          >
            {isMuted ? 'Activar sonido' : 'Silenciar'}
          </button>
          <button
            type="button"
            onClick={() => setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'))}
            className="rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/20 sm:text-sm"
          >
            {fitMode === 'contain' ? 'Rellenar' : 'Ajustar'}
          </button>
          <button
            type="button"
            onClick={() => setShowStats((s) => !s)}
            className="rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/20 sm:text-sm"
          >
            {showStats ? 'Ocultar datos' : 'Ver datos'}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/20 sm:text-sm"
          >
            {isFullscreen ? 'Salir pantalla completa' : 'Pantalla completa'}
          </button>
          <button
            type="button"
            onClick={() => clearTvSession(true)}
            className="rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-red-500 sm:text-sm"
          >
            Desconectar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0d1117] text-slate-100">
      <header className="mx-auto flex max-w-5xl items-center justify-between gap-4 border-b border-slate-800 px-4 py-4 sm:px-6 sm:py-5">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-white sm:text-xl">
            ScreenCast TV
          </h1>
          <p className="text-xs text-slate-400">
            TV, PC y móvil ·{' '}
            <span className={turnActive ? 'text-emerald-400' : 'text-amber-400'}>
              {turnActive ? 'TURN activo (cualquier red)' : 'Solo P2P directo (sin TURN)'}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setTurnDraft(turnConfig);
            setShowTurnPanel((v) => !v);
          }}
          className="rounded-lg border border-slate-700 bg-[#151b26] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800 sm:text-sm"
        >
          {showTurnPanel ? 'Cerrar Red' : 'Red / TURN'}
        </button>
      </header>

      {showTurnPanel && (
        <div className="mx-auto max-w-5xl px-4 pt-4 sm:px-6">
          <div className="rounded-2xl border border-slate-700 bg-[#151b26] p-5 shadow-xl">
            <h2 className="text-sm font-semibold text-white">
              Servidor TURN (para conectar entre distintos Wi-Fi, 4G/5G o routers con bloqueo)
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Pega credenciales de Cloudflare Realtime TURN o Metered.ca (se guardan en este dispositivo). Para que se apliquen a todos los dispositivos automáticamente, pégalas en{' '}
              <code className="text-slate-200">STATIC_TURN_SERVERS</code> dentro de{' '}
              <code className="text-slate-200">src/App.tsx</code>.
            </p>

            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              <input
                type="text"
                placeholder="turn:servidor:3478?transport=udp"
                value={turnDraft.url}
                onChange={(e) => setTurnDraft((d) => ({ ...d, url: e.target.value }))}
                style={{ colorScheme: 'dark' }}
                className="rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-xs text-white outline-none focus:border-slate-400"
              />
              <input
                type="text"
                placeholder="Usuario (username)"
                value={turnDraft.username}
                onChange={(e) => setTurnDraft((d) => ({ ...d, username: e.target.value }))}
                style={{ colorScheme: 'dark' }}
                className="rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-xs text-white outline-none focus:border-slate-400"
              />
              <input
                type="password"
                placeholder="Contraseña (credential)"
                value={turnDraft.credential}
                onChange={(e) => setTurnDraft((d) => ({ ...d, credential: e.target.value }))}
                style={{ colorScheme: 'dark' }}
                className="rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-xs text-white outline-none focus:border-slate-400"
              />
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleSaveTurn}
                className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-slate-200"
              >
                Guardar y reconectar
              </button>
              <button
                type="button"
                onClick={handleClearTurn}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
              >
                Borrar TURN
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="mx-auto mt-4 flex max-w-5xl gap-2 px-4 md:hidden">
        <button
          type="button"
          onClick={() => setMobileTab('receive')}
          className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-medium transition ${
            mobileTab === 'receive'
              ? 'bg-white text-slate-950'
              : 'border border-slate-800 bg-[#151b26] text-slate-300'
          }`}
        >
          Recibir pantalla
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('share')}
          className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-medium transition ${
            mobileTab === 'share'
              ? 'bg-white text-slate-950'
              : 'border border-slate-800 bg-[#151b26] text-slate-300'
          }`}
        >
          Compartir
        </button>
      </div>

      <main className="mx-auto grid max-w-5xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 md:grid-cols-2 md:py-10">
        <section
          className={`${
            mobileTab === 'receive' ? 'flex' : 'hidden'
          } flex-col justify-between rounded-2xl border border-slate-800 bg-[#151b26] p-6 shadow-xl sm:p-8 md:flex`}
        >
          <div>
            <p className="text-sm font-medium text-slate-400">TV · PC · Móvil (receptor)</p>
            <h2 className="mt-1 text-2xl font-bold text-white">Código de esta pantalla</h2>

            <div className="mt-8 flex min-h-24 flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#0b0f17] px-4 py-6">
              {tvStatus === 'ready' && tvCode ? (
                <span className="font-mono text-4xl font-bold tracking-[0.28em] text-white sm:text-5xl">
                  {tvCode}
                </span>
              ) : tvStatus === 'error' ? (
                <div className="text-center">
                  <p className="text-sm text-red-400">{tvError}</p>
                  <button
                    type="button"
                    onClick={() => setTvRetry((n) => n + 1)}
                    className="mt-3 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-slate-200"
                  >
                    Reintentar
                  </button>
                </div>
              ) : (
                <span className="text-sm text-slate-400">Generando código...</span>
              )}
            </div>

            {tvStatus === 'ready' && tvCode && (
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  {linkCopied ? 'Enlace copiado' : 'Copiar enlace directo'}
                </button>
                <button
                  type="button"
                  onClick={() => setTvRetry((n) => n + 1)}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  Nuevo código
                </button>
              </div>
            )}
          </div>

          <p className="mt-8 text-sm text-slate-400">
            Deja esta pestaña abierta aquí e introduce el código en el ordenador que quieras ver.
          </p>
        </section>

        <section
          className={`${
            mobileTab === 'share' ? 'flex' : 'hidden'
          } flex-col justify-between rounded-2xl border border-slate-800 bg-[#151b26] p-6 shadow-xl sm:p-8 md:flex`}
        >
          <div>
            <p className="text-sm font-medium text-slate-400">Ordenador (emisor)</p>
            <h2 className="mt-1 text-2xl font-bold text-white">Compartir pantalla</h2>

            {!supportsScreenCapture && (
              <div className="mt-4 rounded-xl border border-amber-900/80 bg-amber-950/50 px-4 py-3 text-xs text-amber-200">
                Este navegador no permite emitir pantalla (habitual en móviles iOS/Android). Úsalo como receptor o abre la web en un PC con Chrome, Edge o Firefox para emitir.
              </div>
            )}

            <label htmlFor="tv-code-input" className="mt-6 block text-sm font-medium text-slate-300">
              Código de la pantalla receptora
            </label>
            <input
              id="tv-code-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="000000"
              value={inputCode}
              disabled={pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing'}
              style={{ colorScheme: 'dark' }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && pcStatus !== 'sharing' && pcStatus !== 'connecting') {
                  void handleStartSharing();
                }
              }}
              onChange={(e) => {
                setInputCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (pcStatus === 'error') {
                  setPcStatus('idle');
                  setPcError('');
                }
              }}
              className="mt-2 w-full rounded-xl border border-slate-700 bg-[#0b0f17] px-4 py-4 text-center font-mono text-2xl font-semibold tracking-[0.3em] text-white outline-none transition placeholder:text-slate-600 focus:border-slate-400 disabled:opacity-60"
            />

            <label htmlFor="quality-select" className="mt-4 block text-sm font-medium text-slate-300">
              Calidad y códec
            </label>
            <select
              id="quality-select"
              value={qualityId}
              disabled={pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing'}
              style={{ colorScheme: 'dark' }}
              onChange={(e) => setQualityId(e.target.value as QualityPresetId)}
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-[#0b0f17] px-3 py-3 text-sm text-white outline-none focus:border-slate-400 disabled:opacity-60"
            >
              {QUALITY_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label} — {preset.hint}
                </option>
              ))}
            </select>

            <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={includeAudio}
                disabled={pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing'}
                onChange={(e) => setIncludeAudio(e.target.checked)}
                className="h-4 w-4 accent-white"
              />
              Incluir audio del sistema o pestaña (si el navegador lo permite)
            </label>

            {pcError && (
              <div className="mt-4 rounded-xl border border-red-900/80 bg-red-950/60 px-4 py-3 text-sm text-red-300">
                {pcError}
              </div>
            )}

            {pcStatus === 'connecting' && (
              <div className="mt-4 rounded-xl border border-slate-700 bg-slate-800/70 px-4 py-3 text-sm text-slate-200">
                Negociando conexión directa / TURN...
              </div>
            )}

            {pcStatus === 'retrying' && (
              <div className="mt-4 rounded-xl border border-amber-800 bg-amber-950/60 px-4 py-3 text-sm text-amber-200">
                Reintentando conexión ICE automáticamente...
              </div>
            )}

            {pcStatus === 'sharing' && (
              <div className="mt-4 rounded-xl border border-emerald-900/80 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-300">
                Compartiendo en directo{pcRoute ? ` (${pcRoute})` : ''}.
              </div>
            )}

            {pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing' ? (
              <button
                type="button"
                onClick={() => stopSharing(true)}
                className="mt-5 w-full rounded-xl bg-red-600 px-4 py-4 text-base font-semibold text-white transition hover:bg-red-500"
              >
                Dejar de compartir
              </button>
            ) : (
              <button
                type="button"
                disabled={!supportsScreenCapture}
                onClick={() => void handleStartSharing()}
                className="mt-5 w-full rounded-xl bg-white px-4 py-4 text-base font-semibold text-slate-950 transition hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Compartir pantalla
              </button>
            )}
          </div>

          <p className="mt-8 text-sm text-slate-400">
            Funciona entre TV, PC y móvil. Con TURN activo no importa el Wi-Fi ni si usas datos móviles.
          </p>
        </section>
      </main>
    </div>
  );
}

export default App;
