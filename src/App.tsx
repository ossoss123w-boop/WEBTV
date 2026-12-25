import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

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

interface ReceiverWithLatency extends RTCRtpReceiver {
  playoutDelayHint?: number;
  jitterBufferTarget: number | null;
}

interface EncodingWithPriority extends RTCRtpEncodingParameters {
  networkPriority?: 'very-low' | 'low' | 'medium' | 'high';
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
  codec: string;
  route: string;
  impl: string;
  limit: string;
  dropped: number;
  freezes: number;
  jitterMs: number;
  rttMs: number;
  frames: number;
}

interface CandidateSummary {
  total: number;
  ipv4: number;
  mdns: number;
  srflx: number;
  relay: number;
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

const STATIC_TURN_SERVERS: RTCIceServer[] = [];

type QualityPresetId =
  | '1080p60-gaming'
  | '1080p60-fluido'
  | '720p60-ultra'
  | '1080p60-nitido'
  | '1080p30-tv';

type CodecPref = 'h264-baseline' | 'h264-high' | 'auto' | 'vp8';
type LatencyMode = 'gaming' | 'balanced' | 'smooth';

interface LiveSettings {
  mbps: number;
  fps: number;
  scale: number;
  latency: LatencyMode;
}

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
  degradation: 'maintain-resolution' | 'maintain-framerate';
  contentHint: 'detail' | 'motion';
  lockResolution: boolean;
}

const QUALITY_PRESETS: QualityPreset[] = [
  {
    id: '1080p60-gaming',
    label: '1080p · 60 fps Gaming Ultra (LAN)',
    hint: 'Hasta 20 Mbps · máxima calidad + 60 fps fluidos',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 20_000_000,
    startBitrateKbps: 12_000,
    minBitrateKbps: 3_000,
    maxFps: 60,
    degradation: 'maintain-framerate',
    contentHint: 'motion',
    lockResolution: false,
  },
  {
    id: '1080p60-fluido',
    label: '1080p · 60 fps Fluido',
    hint: 'Hasta 12 Mbps · equilibrado para Wi-Fi normal',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 12_000_000,
    startBitrateKbps: 6_500,
    minBitrateKbps: 1_000,
    maxFps: 60,
    degradation: 'maintain-framerate',
    contentHint: 'motion',
    lockResolution: false,
  },
  {
    id: '720p60-ultra',
    label: '720p · 60 fps Máxima Fluidez',
    hint: 'Hasta 8 Mbps · cero tirones si el PC/TV va justo',
    maxWidth: 1280,
    maxHeight: 720,
    maxBitrate: 8_000_000,
    startBitrateKbps: 4_500,
    minBitrateKbps: 800,
    maxFps: 60,
    degradation: 'maintain-framerate',
    contentHint: 'motion',
    lockResolution: false,
  },
  {
    id: '1080p60-nitido',
    label: '1080p · 60 fps Texto Nítido',
    hint: 'Hasta 18 Mbps · no baja resolución (ideal escritorio)',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 18_000_000,
    startBitrateKbps: 10_000,
    minBitrateKbps: 2_500,
    maxFps: 60,
    degradation: 'maintain-resolution',
    contentHint: 'detail',
    lockResolution: true,
  },
  {
    id: '1080p30-tv',
    label: '1080p · 30 fps Estable (Bajo CPU)',
    hint: 'Hasta 6 Mbps · más ligero para Smart TV',
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 6_000_000,
    startBitrateKbps: 3_000,
    minBitrateKbps: 500,
    maxFps: 30,
    degradation: 'maintain-resolution',
    contentHint: 'detail',
    lockResolution: true,
  },
];

const LATENCY_LABELS: Record<LatencyMode, string> = {
  gaming: 'Buffer: Gaming (0-10 ms)',
  balanced: 'Buffer: Equilibrado (25 ms)',
  smooth: 'Buffer: Suave (50 ms)',
};
const LATENCY_MS: Record<LatencyMode, number> = { gaming: 0, balanced: 25, smooth: 50 };
const MAX_SDP_KBPS = 30_000;

type TvStatus = 'loading' | 'ready' | 'receiving' | 'error';
type PcStatus = 'idle' | 'connecting' | 'retrying' | 'sharing' | 'error';
type MobileTab = 'receive' | 'share';
type IceMode = 'all' | 'relay';

function emptySummary(): CandidateSummary {
  return { total: 0, ipv4: 0, mdns: 0, srflx: 0, relay: 0 };
}

function addCandidateLine(summary: CandidateSummary, rawLine: string): void {
  const line = rawLine.trim();
  if (!line.startsWith('candidate:') && !line.startsWith('a=candidate:')) return;
  summary.total += 1;
  const parts = line.split(/\s+/);
  const address = parts[4] || '';
  const typIdx = parts.indexOf('typ');
  const typ = typIdx >= 0 ? parts[typIdx + 1] : '';
  if (/\.local$/i.test(address)) summary.mdns += 1;
  else if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) summary.ipv4 += 1;
  if (typ === 'srflx') summary.srflx += 1;
  if (typ === 'relay') summary.relay += 1;
}

function summarizeSdpCandidates(sdp?: string | null): CandidateSummary {
  const summary = emptySummary();
  if (!sdp) return summary;
  const lines = sdp.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('a=candidate:')) {
      addCandidateLine(summary, line);
    }
  }
  return summary;
}

function pickSummary(a: CandidateSummary, b: CandidateSummary): CandidateSummary {
  return a.total >= b.total ? a : b;
}

function formatSummary(s: CandidateSummary): string {
  return `${s.total} (IPv4:${s.ipv4} .local:${s.mdns} srflx:${s.srflx} relay:${s.relay})`;
}

function buildIceDiag(pc: RTCPeerConnection, localEvents: CandidateSummary): string {
  const local = pickSummary(summarizeSdpCandidates(pc.localDescription?.sdp), localEvents);
  const remote = summarizeSdpCandidates(pc.remoteDescription?.sdp);
  return `ICE:${pc.iceConnectionState} | local:${formatSummary(local)} | remoto:${formatSummary(remote)}`;
}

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

function hasTurnEntry(servers: RTCIceServer[]): boolean {
  return servers.some((server) => {
    const list = Array.isArray(server.urls) ? server.urls : [server.urls];
    return list.some((u) => /^turns?:/i.test(String(u).trim()));
  });
}

function hasTurnConfigured(custom: CustomTurnConfig): boolean {
  return hasTurnEntry(buildIceServers(custom));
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
      out.push(line);
    }

    return out.join(eol);
  } catch {
    return sdp;
  }
}

function mungeOpus(sdp: string): string {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${pt} ([^\r\n]*)`), (_m, params: string) => {
    const kept = params
      .split(';')
      .filter((p) => p && !/^\s*(stereo|sprop-stereo|maxaveragebitrate|cbr|usedtx)=/.test(p));
    return `a=fmtp:${pt} ${[...kept, 'stereo=1', 'sprop-stereo=1', 'maxaveragebitrate=192000', 'cbr=1', 'usedtx=0'].join(';')}`;
  });
}

// El emisor configura sus codificadores con la RESPUESTA de la tele: se ajusta aquí, en el PC.
function patchRemoteAnswer(pc: RTCPeerConnection, preset: QualityPreset, boost: boolean): void {
  const original = pc.setRemoteDescription.bind(pc) as (d: RTCSessionDescriptionInit) => Promise<void>;
  pc.setRemoteDescription = ((desc: RTCSessionDescriptionInit) => {
    if (desc.type !== 'answer' || !desc.sdp) return original(desc);
    let sdp = mungeOpus(desc.sdp);
    if (boost) {
      sdp = boostVideoSdp(sdp, MAX_SDP_KBPS, preset.startBitrateKbps, Math.min(preset.minBitrateKbps, 2000));
    }
    return original({ type: desc.type, sdp }).catch(() => original(desc));
  }) as RTCPeerConnection['setRemoteDescription'];
}

function applyCodecPreference(pc: RTCPeerConnection, pref: CodecPref): void {
  if (pref === 'auto') return;
  try {
    if (typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) return;
    const caps = RTCRtpSender.getCapabilities('video');
    if (!caps?.codecs?.length) return;

    let reordered: typeof caps.codecs = [];

    if (pref === 'h264-baseline' || pref === 'h264-high') {
      const h264 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === 'video/h264');
      if (h264.length === 0) return;

      const isMode1 = (c: (typeof h264)[number]) =>
        (c.sdpFmtpLine || '').toLowerCase().includes('packetization-mode=1');

      const high = h264.filter((c) => {
        const f = (c.sdpFmtpLine || '').toLowerCase();
        return isMode1(c) && /profile-level-id=(64|4d)/.test(f);
      });
      const baseline = h264.filter((c) => {
        const f = (c.sdpFmtpLine || '').toLowerCase();
        return isMode1(c) && (f.includes('42e01f') || f.includes('42001f'));
      });
      const mode1Rest = h264.filter(
        (c) => !high.includes(c) && !baseline.includes(c) && isMode1(c),
      );
      const otherH264 = h264.filter(
        (c) => !high.includes(c) && !baseline.includes(c) && !mode1Rest.includes(c),
      );
      const nonH264 = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== 'video/h264');

      reordered =
        pref === 'h264-high'
          ? [...high, ...baseline, ...mode1Rest, ...otherH264, ...nonH264]
          : [...baseline, ...high, ...mode1Rest, ...otherH264, ...nonH264];
    } else if (pref === 'vp8') {
      const vp8 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === 'video/vp8');
      if (vp8.length === 0) return;
      const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== 'video/vp8');
      reordered = [...vp8, ...rest];
    }

    if (reordered.length === 0) return;

    pc.getTransceivers().forEach((transceiver) => {
      if (
        transceiver.sender.track?.kind === 'video' &&
        typeof transceiver.setCodecPreferences === 'function'
      ) {
        transceiver.setCodecPreferences(reordered);
      }
    });
  } catch {
    // Ignorar si el navegador no soporta setCodecPreferences
  }
}

async function tuneSenders(
  pc: RTCPeerConnection,
  preset: QualityPreset,
  live: LiveSettings,
  keyFrame = false,
): Promise<void> {
  for (const sender of pc.getSenders()) {
    const kind = sender.track?.kind;
    if (!kind) continue;
    // Dos pasadas: si el navegador rechaza la prioridad, el bitrate y los FPS ya quedaron aplicados.
    for (const withPriority of [false, true]) {
      try {
        const params = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
        if (!params.encodings?.length) params.encodings = [{}];
        const enc = params.encodings[0] as EncodingWithPriority;
        if (kind === 'video') {
          enc.maxBitrate = live.mbps * 1_000_000;
          enc.maxFramerate = live.fps;
          enc.scaleResolutionDownBy = live.scale;
          params.degradationPreference = preset.degradation;
        } else {
          enc.maxBitrate = 192_000;
        }
        if (withPriority) {
          enc.priority = 'high';
          enc.networkPriority = 'high';
        }
        const apply = sender.setParameters.bind(sender) as (p: RTCRtpSendParameters, o?: unknown) => Promise<void>;
        await apply(
          params,
          keyFrame && kind === 'video' ? { encodingOptions: params.encodings.map(() => ({ keyFrame: true })) } : undefined,
        );
      } catch {
        // Parámetro no soportado
      }
    }
  }
}

function applySingleReceiverTuning(receiver: RTCRtpReceiver, mode: LatencyMode): void {
  const rx = receiver as ReceiverWithLatency;
  // El audio necesita al menos 20 ms para no chasquear
  const ms = receiver.track?.kind === 'audio' ? Math.max(20, LATENCY_MS[mode]) : LATENCY_MS[mode];
  try {
    if ('playoutDelayHint' in rx) rx.playoutDelayHint = ms / 1000;
    if ('jitterBufferTarget' in rx) rx.jitterBufferTarget = ms;
  } catch {
    // VIDAA puede no soportarlo
  }
}

function applyReceiverTuning(pc: RTCPeerConnection | undefined, mode: LatencyMode): void {
  pc?.getReceivers().forEach((r) => applySingleReceiverTuning(r, mode));
}

function mapRouteLabel(localType?: string, remoteType?: string): string {
  if (localType === 'relay' || remoteType === 'relay') return 'Relay TURN';
  if (localType === 'host' && remoteType === 'host') return 'Red local P2P';
  if (localType || remoteType) return 'Directo P2P';
  return 'Conectando';
}

interface StatsMemory {
  bytes: number;
  ts: number;
  delay: number;
  count: number;
}

async function readStats(
  pc: RTCPeerConnection,
  direction: 'inbound-rtp' | 'outbound-rtp',
  mem: StatsMemory,
): Promise<StreamStats> {
  const report = await pc.getStats();
  const all = new Map<string, Record<string, unknown>>();
  report.forEach((v) => all.set(String((v as { id: string }).id), v as Record<string, unknown>));
  const list = [...all.values()];
  const rtp = list.find((i) => i.type === direction && i.kind === 'video') ?? {};
  const transport = list.find((i) => i.type === 'transport' && i.selectedCandidatePairId);
  const pair =
    all.get(String(transport?.selectedCandidatePairId)) ??
    list.find((i) => i.type === 'candidate-pair' && i.state === 'succeeded' && i.nominated) ??
    {};
  const num = (v: unknown) => Number(v || 0);
  const bytes = num(direction === 'inbound-rtp' ? rtp.bytesReceived : rtp.bytesSent);
  const ts = num(rtp.timestamp);
  const mbps = mem.ts && ts > mem.ts && bytes >= mem.bytes ? (bytes - mem.bytes) / (ts - mem.ts) / 125 : 0;
  const delay = num(rtp.jitterBufferDelay);
  const count = num(rtp.jitterBufferEmittedCount);
  const jitterMs = count > mem.count ? ((delay - mem.delay) / (count - mem.count)) * 1000 : 0;
  Object.assign(mem, { bytes, ts, delay, count });
  return {
    width: num(rtp.frameWidth),
    height: num(rtp.frameHeight),
    fps: Math.round(num(rtp.framesPerSecond)),
    mbps: Number(mbps.toFixed(1)),
    codec: String(all.get(String(rtp.codecId))?.mimeType || '').replace('video/', ''),
    route: mapRouteLabel(
      all.get(String(pair.localCandidateId))?.candidateType as string | undefined,
      all.get(String(pair.remoteCandidateId))?.candidateType as string | undefined,
    ),
    impl: String((direction === 'inbound-rtp' ? rtp.decoderImplementation : rtp.encoderImplementation) || 'oculto por el navegador'),
    limit: String(rtp.qualityLimitationReason || ''),
    dropped: num(rtp.framesDropped),
    freezes: num(rtp.freezeCount),
    jitterMs: Math.round(jitterMs),
    rttMs: Math.round(num(pair.currentRoundTripTime) * 1000),
    frames: num(rtp.framesDecoded),
  };
}

interface TvStatsBadgeProps {
  callRef: RefObject<PeerMediaConnection | null>;
  connRef: RefObject<PeerDataConnection | null>;
  visible: boolean;
}

// Aislado: actualizar estadísticas no redibuja el <video>
function TvStatsBadge({ callRef, connRef, visible }: TvStatsBadgeProps) {
  const [stats, setStats] = useState<StreamStats | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    const mem: StatsMemory = { bytes: 0, ts: 0, delay: 0, count: 0 };
    const interval = window.setInterval(async () => {
      const pc = callRef.current?.peerConnection;
      if (!pc) return;
      try {
        const next = await readStats(pc, 'inbound-rtp', mem);
        if (visibleRef.current) setStats(next);
        connRef.current?.send({ type: 'tv-stats', stats: next });
      } catch {
        // Cerrando
      }
    }, 2000);
    return () => window.clearInterval(interval);
  }, [callRef, connRef]);

  if (!visible || !stats) return null;

  return (
    <div className="fixed top-4 left-4 rounded-lg bg-black/80 px-3 py-2 font-mono text-xs text-slate-200">
      <div>{stats.width}×{stats.height} · {stats.fps} fps · {stats.mbps} Mbps · {stats.codec} · {stats.route}</div>
      <div>Deco: {stats.impl} · perdidos {stats.dropped} · congelados {stats.freezes}</div>
      <div>Buffer {stats.jitterMs} ms · RTT {stats.rttMs} ms</div>
    </div>
  );
}

interface PcPanelProps {
  pcRef: RefObject<RTCPeerConnection | null>;
  connRef: RefObject<PeerDataConnection | null>;
  liveRef: RefObject<LiveSettings>;
  tvStatsRef: RefObject<StreamStats | null>;
  preset: QualityPreset;
}

function PcPanel({ pcRef, connRef, liveRef, tvStatsRef, preset }: PcPanelProps) {
  const [live, setLive] = useState<LiveSettings>(() => ({ ...liveRef.current }));
  const [pcStats, setPcStats] = useState<StreamStats | null>(null);

  useEffect(() => {
    const mem: StatsMemory = { bytes: 0, ts: 0, delay: 0, count: 0 };
    const interval = window.setInterval(() => {
      const pc = pcRef.current;
      if (pc) readStats(pc, 'outbound-rtp', mem).then(setPcStats).catch(() => {});
    }, 2000);
    return () => window.clearInterval(interval);
  }, [pcRef]);

  const update = (patch: Partial<LiveSettings>) => {
    const next = { ...liveRef.current, ...patch };
    liveRef.current = next;
    setLive(next);
    if (pcRef.current) void tuneSenders(pcRef.current, preset, next);
    if (patch.latency) connRef.current?.send({ type: 'latency', mode: patch.latency });
  };

  const select = (label: string, value: string | number, options: [string | number, string][], onPick: (v: string) => void) => (
    <label className="text-xs text-slate-400">
      {label}
      <select
        value={value}
        onChange={(e) => onPick(e.target.value)}
        style={{ colorScheme: 'dark' }}
        className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-2 text-white"
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
    </label>
  );
  const tv = tvStatsRef.current;

  return (
    <div className="mt-4 rounded-xl border border-slate-700 p-3">
      <div className="grid grid-cols-2 gap-2">
        {select('Bitrate', live.mbps, [...new Set([6, 8, 10, 12, 15, 18, 20, 25])].map((n) => [n, `${n} Mbps`]), (v) => update({ mbps: Number(v) }))}
        {select('FPS', live.fps, [[30, '30'], [60, '60']], (v) => update({ fps: Number(v) }))}
        {select('Escala', live.scale, [[1, '1x'], [1.25, '1.25x'], [1.5, '1.5x']], (v) => update({ scale: Number(v) }))}
        {select('Buffer TV', live.latency, Object.entries(LATENCY_LABELS), (v) => update({ latency: v as LatencyMode }))}
      </div>
      <button
        type="button"
        onClick={() => pcRef.current && void tuneSenders(pcRef.current, preset, liveRef.current, true)}
        className="mt-2 w-full rounded-lg bg-slate-800 px-3 py-2 text-xs text-slate-200"
      >
        Reaplicar y pedir keyframe
      </button>
      {pcStats && (
        <div className="mt-2 font-mono text-xs break-words text-slate-300">
          <div>PC: {pcStats.width}×{pcStats.height} · {pcStats.fps} fps · {pcStats.mbps} Mbps · {pcStats.codec}</div>
          <div>Codificador: {pcStats.impl} · límite: {pcStats.limit || 'n/d'} · RTT {pcStats.rttMs} ms</div>
          {tv && (
            <>
              <div>TV: {tv.width}×{tv.height} · {tv.fps} fps · buffer {tv.jitterMs} ms</div>
              <div>Deco: {tv.impl} · perdidos {tv.dropped} · congelados {tv.freezes}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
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
  const [tvDiag, setTvDiag] = useState<string>('Iniciando receptor...');
  const [hasVideoFrame, setHasVideoFrame] = useState<boolean>(false);
  const [tvRetry, setTvRetry] = useState<number>(0);
  const [linkCopied, setLinkCopied] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [latencyMode, setLatencyMode] = useState<LatencyMode>('balanced');
  const [showStats, setShowStats] = useState<boolean>(true);

  const [inputCode, setInputCode] = useState<string>(initialUrlCode);
  const [qualityId, setQualityId] = useState<QualityPresetId>('1080p60-gaming');
  const [codecPref, setCodecPref] = useState<CodecPref>('h264-baseline');
  const [boostSdp, setBoostSdp] = useState<boolean>(true);
  const [includeAudio, setIncludeAudio] = useState<boolean>(true);
  const [pcStatus, setPcStatus] = useState<PcStatus>('idle');
  const [pcError, setPcError] = useState<string>('');
  const [pcDiag, setPcDiag] = useState<string>('');
  const [pcRoute, setPcRoute] = useState<string>('');
  const [ipUnlockMsg, setIpUnlockMsg] = useState<string>('');

  const tvPeerRef = useRef<PeerInstance | null>(null);
  const tvCallRef = useRef<PeerMediaConnection | null>(null);
  const tvConnRef = useRef<PeerDataConnection | null>(null);
  const tvCallFailedRef = useRef<boolean>(false);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const isMutedRef = useRef<boolean>(false);
  const latencyModeRef = useRef<LatencyMode>('balanced');

  const pcPeerRef = useRef<PeerInstance | null>(null);
  const pcCallRef = useRef<PeerMediaConnection | null>(null);
  const pcConnRef = useRef<PeerDataConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pcRetryTimerRef = useRef<number | null>(null);
  const pcTuneTimersRef = useRef<number[]>([]);

  const pcRtcRef = useRef<RTCPeerConnection | null>(null);
  const liveRef = useRef<LiveSettings>({ mbps: 20, fps: 60, scale: 1, latency: 'balanced' });
  const tvStatsRef = useRef<StreamStats | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);

  const videoRef = useRef<VideoWithWebkit | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    latencyModeRef.current = latencyMode;
    applyReceiverTuning(tvCallRef.current?.peerConnection, latencyMode);
  }, [latencyMode]);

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
    (notifyPc = false, diagMessage?: string) => {
      if (notifyPc && tvConnRef.current) {
        try {
          tvConnRef.current.send({ type: 'tv-closed' });
        } catch {
          // Ignorar
        }
      }
      const oldCall = tvCallRef.current;
      const oldConn = tvConnRef.current;
      tvCallRef.current = null;
      tvConnRef.current = null;
      if (oldCall) oldCall.close();
      if (oldConn) oldConn.close();

      remoteStreamRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setHasVideoFrame(false);
      setAutoplayBlocked(false);
      if (diagMessage) {
        setTvDiag(diagMessage);
      }
      releaseWakeLock();
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      setTvStatus((prev) => (prev === 'receiving' ? 'ready' : prev));
    },
    [releaseWakeLock],
  );

  const clearTuneTimers = useCallback(() => {
    pcTuneTimersRef.current.forEach((id) => window.clearTimeout(id));
    pcTuneTimersRef.current = [];
  }, []);

  const stopSharing = useCallback(
    (notifyTv = true, keepError = false) => {
      if (pcRetryTimerRef.current !== null) {
        window.clearTimeout(pcRetryTimerRef.current);
        pcRetryTimerRef.current = null;
      }
      clearTuneTimers();

      const oldConn = pcConnRef.current;
      const oldCall = pcCallRef.current;
      const oldPeer = pcPeerRef.current;
      const oldStream = localStreamRef.current;

      pcConnRef.current = null;
      pcCallRef.current = null;
      pcPeerRef.current = null;
      localStreamRef.current = null;
      pcRtcRef.current = null;
      tvStatsRef.current = null;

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

      if (!keepError) {
        setPcStatus('idle');
        setPcError('');
      }
      setPcRoute('');
    },
    [clearTuneTimers],
  );

  const tryPlayUnmutedFirst = useCallback((video: HTMLVideoElement, wantMuted: boolean) => {
    video.muted = wantMuted;
    video.volume = 1;
    video
      .play()
      .then(() => {
        if (!wantMuted) {
          setAutoplayBlocked(false);
        }
      })
      .catch(() => {
        if (!wantMuted) {
          setAutoplayBlocked(true);
          setIsMuted(true);
          isMutedRef.current = true;
          video.muted = true;
          video.play().catch(() => {});
        }
      });
  }, []);

  // Receptor (TV, PC y móvil)
  useEffect(() => {
    let cancelled = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    setTvStatus('loading');
    setTvError('');
    setTvCode('');
    setHasVideoFrame(false);
    setTvDiag('Conectando al servidor de códigos...');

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
                if (tvCallRef.current === call && !tvCallFailedRef.current) {
                  clearTvSession(false, 'Transmisión finalizada desde el ordenador.');
                }
              };
            }
          });
          applyReceiverTuning(call.peerConnection, latencyModeRef.current);
          setTvStatus('receiving');
          if (videoRef.current) {
            if (videoRef.current.srcObject !== target) {
              videoRef.current.srcObject = target;
            }
            if (videoRef.current.paused) {
              tryPlayUnmutedFirst(videoRef.current, isMutedRef.current);
            }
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
            setTvDiag('Listo · esperando llamada del ordenador...');
          });

          peer.on('connection', (conn) => {
            if (tvConnRef.current && tvConnRef.current !== conn) {
              tvConnRef.current.close();
            }
            tvConnRef.current = conn;
            conn.on('data', (data) => {
              const msg = data as { type?: string; mode?: LatencyMode } | null;
              if (msg?.type === 'latency' && msg.mode && msg.mode in LATENCY_MS) {
                setLatencyMode(msg.mode);
              }
              if (
                typeof data === 'object' &&
                data !== null &&
                'type' in data &&
                (data as { type: unknown }).type === 'stop'
              ) {
                if (!tvCallFailedRef.current) {
                  clearTvSession(false, 'Transmisión detenida desde el ordenador.');
                } else {
                  clearTvSession(false);
                }
              }
            });
            conn.on('close', () => {
              if (tvConnRef.current === conn) {
                tvConnRef.current = null;
              }
            });
          });

          peer.on('call', (call) => {
            const previousCall = tvCallRef.current;
            tvCallRef.current = call;
            if (previousCall && previousCall !== call) previousCall.close();
            tvCallFailedRef.current = false;
            remoteStreamRef.current = null;
            setHasVideoFrame(false);
            setAutoplayBlocked(false);
            setIsMuted(false);
            isMutedRef.current = false;
            setTvDiag('Llamada recibida · negociando ICE...');

            call.answer(undefined, { sdpTransform: mungeOpus });

            call.on('stream', (stream) => {
              attachRemoteStream(stream, call);
            });

            const pc = call.peerConnection;
            if (pc) {
              applyReceiverTuning(pc, latencyModeRef.current);
              const localEvents = emptySummary();
              const refreshDiag = (prefix?: string) => {
                if (tvCallRef.current !== call) return;
                const d = buildIceDiag(pc, localEvents);
                setTvDiag(prefix ? `${prefix} | ${d}` : d);
              };

              pc.addEventListener('icecandidate', (ev) => {
                if (tvCallRef.current !== call || !ev.candidate) return;
                addCandidateLine(localEvents, ev.candidate.candidate);
                refreshDiag();
              });

              pc.addEventListener('iceconnectionstatechange', () => {
                if (tvCallRef.current !== call) return;
                const state = pc.iceConnectionState;
                if (state === 'failed') {
                  tvCallFailedRef.current = true;
                  const finalDiag = `FALLO ICE | ${buildIceDiag(pc, localEvents)}`;
                  clearTvSession(false, finalDiag);
                  return;
                }
                if (state === 'connected' || state === 'completed') {
                  applyReceiverTuning(pc, latencyModeRef.current);
                }
                refreshDiag();
              });

              pc.addEventListener('track', (ev) => {
                if (ev.receiver) {
                  applySingleReceiverTuning(ev.receiver, latencyModeRef.current);
                }
                if (ev.streams && ev.streams[0]) {
                  attachRemoteStream(ev.streams[0], call);
                } else if (ev.track) {
                  attachRemoteStream(new MediaStream([ev.track]), call);
                }
                refreshDiag('Pista recibida');
              });

              pc.addEventListener('connectionstatechange', () => {
                if (tvCallRef.current !== call) return;
                if (pc.connectionState === 'failed') {
                  tvCallFailedRef.current = true;
                  const finalDiag = `CONEXION FALLIDA | ${buildIceDiag(pc, localEvents)}`;
                  clearTvSession(false, finalDiag);
                } else if (pc.connectionState === 'closed' && !tvCallFailedRef.current) {
                  clearTvSession(false, `Conexión cerrada | ${buildIceDiag(pc, localEvents)}`);
                } else {
                  refreshDiag();
                }
              });
            }

            call.on('close', () => {
              if (tvCallRef.current === call) {
                if (tvCallFailedRef.current) {
                  clearTvSession(false);
                } else {
                  clearTvSession(false, 'El ordenador cerró la llamada antes de conectar.');
                }
              }
            });

            call.on('error', (err) => {
              if (tvCallRef.current === call) {
                tvCallFailedRef.current = true;
                clearTvSession(false, `Error en llamada: ${err.type || 'desconocido'}`);
              }
            });
          });

          peer.on('disconnected', () => {
            if (cancelled || peer.destroyed) return;
            setTvDiag('Reconectando señalización...');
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
            setTvDiag(`Error PeerJS: ${err.type}`);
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
  }, [tvRetry, turnConfig, clearTvSession, tryPlayUnmutedFirst]);

  // Al pasar a receiving, arranca el <video> sin silenciar y activa WakeLock
  useEffect(() => {
    if (tvStatus !== 'receiving') return;
    const video = videoRef.current;
    if (video && remoteStreamRef.current) {
      video.srcObject = remoteStreamRef.current;
      tryPlayUnmutedFirst(video, isMutedRef.current);
    }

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

    const frameCheck = window.setInterval(() => {
      if (videoRef.current && videoRef.current.videoWidth > 0) {
        setHasVideoFrame(true);
        window.clearInterval(frameCheck);
      }
    }, 400);

    return () => {
      window.clearInterval(frameCheck);
    };
  }, [tvStatus, tryPlayUnmutedFirst]);

  // Si VIDAA bloqueó el audio automático, cualquier toque o tecla del mando lo desbloquea
  useEffect(() => {
    if (tvStatus !== 'receiving' || !autoplayBlocked) return;

    const unlockAudio = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('[data-mute-toggle]')) return;
      const video = videoRef.current;
      if (!video) return;
      video.muted = false;
      video.volume = 1;
      video
        .play()
        .then(() => {
          setIsMuted(false);
          isMutedRef.current = false;
          setAutoplayBlocked(false);
        })
        .catch(() => {});
    };

    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, [tvStatus, autoplayBlocked]);

  // Auto-ocultar controles sin re-renderizar React
  useEffect(() => {
    if (tvStatus !== 'receiving' || !hasVideoFrame) return;
    let timer = 0;
    const show = (visible: boolean) => {
      const el = controlsRef.current;
      if (!el) return;
      el.style.opacity = visible ? '1' : '0';
      el.style.pointerEvents = visible ? 'auto' : 'none';
    };
    const wake = () => {
      show(true);
      window.clearTimeout(timer);
      if (!autoplayBlocked) timer = window.setTimeout(() => show(false), 5000);
    };
    wake();
    const events = ['mousemove', 'pointerdown', 'keydown'];
    events.forEach((e) => window.addEventListener(e, wake));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, wake));
    };
  }, [tvStatus, hasVideoFrame, autoplayBlocked]);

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

  const handleUnlockLocalIp = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setIpUnlockMsg('Este navegador no permite desbloquear la IP local.');
      return;
    }
    try {
      const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      tempStream.getTracks().forEach((t) => t.stop());
      setIpUnlockMsg('IP local desbloqueada en esta pestaña (micro apagado). Pulsa Compartir pantalla ahora.');
    } catch {
      setIpUnlockMsg('Permiso denegado: Chrome seguirá ocultando la IP local como .local.');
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
    setPcDiag('');
    setPcRoute('');

    let stream: MediaStream;
    try {
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: preset.maxWidth },
        height: { ideal: preset.maxHeight },
        frameRate: { ideal: preset.maxFps, max: preset.maxFps },
      };

      const hifiAudioConstraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
        sampleRate: { ideal: 48000 },
      };

      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: includeAudio ? hifiAudioConstraints : false,
        });
      } catch (firstErr) {
        const name = firstErr instanceof DOMException ? firstErr.name : '';
        if (!includeAudio || name === 'NotAllowedError' || name === 'AbortError') {
          throw firstErr;
        }
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
          });
        } catch (secondErr) {
          const secondName = secondErr instanceof DOMException ? secondErr.name : '';
          if (secondName === 'NotAllowedError' || secondName === 'AbortError') {
            throw secondErr;
          }
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: false,
          });
        }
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

    stream.getAudioTracks().forEach((t) => {
      t.contentHint = 'music';
    });
    liveRef.current = {
      mbps: preset.maxBitrate / 1_000_000,
      fps: preset.maxFps,
      scale: 1,
      latency: liveRef.current.latency,
    };
    localStreamRef.current = stream;
    setPcStatus('connecting');
    setPcDiag('Abriendo conexión de señalización...');

    let PeerCtor: PeerConstructor;
    try {
      PeerCtor = await waitForPeerJs();
    } catch (err) {
      stopSharing(false);
      setPcStatus('error');
      setPcError(err instanceof Error ? err.message : 'No se pudo cargar PeerJS.');
      return;
    }

    if (localStreamRef.current !== stream) return;

    const targetId = PEER_PREFIX + cleanCode;
    const iceServers = buildIceServers(turnConfig);
    const hasTurn = hasTurnEntry(iceServers);

    let everUp = false;
    let retries = 0;
    let forcedCodec: CodecPref = codecPref;

    const reconnect = () => {
      if (localStreamRef.current !== stream) return;
      if (pcRetryTimerRef.current !== null) window.clearTimeout(pcRetryTimerRef.current);
      clearTuneTimers();
      const oldCall = pcCallRef.current;
      const oldConn = pcConnRef.current;
      const oldPeer = pcPeerRef.current;
      pcCallRef.current = null;
      pcConnRef.current = null;
      pcPeerRef.current = null;
      pcRtcRef.current = null;
      tvStatsRef.current = null;
      oldCall?.close();
      oldConn?.close();
      oldPeer?.destroy();
      retries += 1;
      if (retries > 10) {
        stopSharing(false, true);
        setPcStatus('error');
        setPcError('No se pudo recuperar la conexión con la tele.');
        return;
      }
      setPcStatus('retrying');
      pcRetryTimerRef.current = window.setTimeout(() => attemptConnection('all'), Math.min(1000 * retries, 5000));
    };

    const attemptConnection = (mode: IceMode) => {
      if (localStreamRef.current !== stream) return;

      if (pcRetryTimerRef.current !== null) {
        window.clearTimeout(pcRetryTimerRef.current);
        pcRetryTimerRef.current = null;
      }

      const senderPeer = new PeerCtor(undefined, {
        config: {
          iceServers,
          iceTransportPolicy: mode,
        },
      });
      pcPeerRef.current = senderPeer;

      let connected = false;
      let switchingToRelay = false;
      const localEvents = emptySummary();
      let activePc: RTCPeerConnection | null = null;

      const clearWatchdog = () => {
        if (pcRetryTimerRef.current !== null) {
          window.clearTimeout(pcRetryTimerRef.current);
          pcRetryTimerRef.current = null;
        }
      };

      const retryRelayOrFail = (reasonMessage: string) => {
        if (
          connected ||
          switchingToRelay ||
          pcPeerRef.current !== senderPeer ||
          localStreamRef.current !== stream
        ) {
          return;
        }
        clearWatchdog();

        if (everUp) {
          reconnect();
          return;
        }

        if (mode === 'all' && hasTurn) {
          switchingToRelay = true;
          const oldCall = pcCallRef.current;
          const oldConn = pcConnRef.current;
          pcCallRef.current = null;
          pcConnRef.current = null;
          pcPeerRef.current = null;
          oldCall?.close();
          oldConn?.close();
          if (!senderPeer.destroyed) {
            senderPeer.destroy();
          }
          setPcStatus('retrying');
          setPcRoute('Relay TURN');
          pcRetryTimerRef.current = window.setTimeout(() => {
            if (localStreamRef.current === stream) {
              attemptConnection('relay');
            }
          }, 250);
          return;
        }

        if (activePc) {
          setPcDiag(buildIceDiag(activePc, localEvents));
        }
        stopSharing(false, true);
        setPcStatus('error');
        const local = activePc ? summarizeSdpCandidates(activePc.localDescription?.sdp) : localEvents;
        const hidden = local.ipv4 === 0 && local.mdns > 0;
        setPcError(
          hidden
            ? 'Chrome está ocultando tu IP (.local, IPv4:0). Pulsa "Desbloquear IP local" y vuelve a compartir.'
            : reasonMessage,
        );
      };

      const armWatchdog = (ms: number, msg: string) => {
        clearWatchdog();
        pcRetryTimerRef.current = window.setTimeout(() => {
          retryRelayOrFail(msg);
        }, ms);
      };

      armWatchdog(
        10_000,
        'No se pudo contactar con el servidor de códigos. Espera un segundo e inténtalo de nuevo.',
      );

      senderPeer.on('open', () => {
        if (switchingToRelay || pcPeerRef.current !== senderPeer || localStreamRef.current !== stream) {
          if (!senderPeer.destroyed) senderPeer.destroy();
          return;
        }

        const call = senderPeer.call(targetId, stream, { sdpTransform: mungeOpus });

        pcCallRef.current = call;

        const failMsg = hasTurn
          ? 'No se pudo conectar ni usando TURN. Revisa credenciales y extensiones.'
          : 'No se completó el P2P directo. Mira abajo el diagnóstico de candidatos (IPv4 vs .local).';

        armWatchdog(mode === 'all' ? (hasTurn ? 9_000 : 16_000) : 16_000, failMsg);

        const pc = call.peerConnection;
        if (pc) {
          activePc = pc;
          applyCodecPreference(pc, forcedCodec);
          patchRemoteAnswer(pc, preset, boostSdp);
          pcRtcRef.current = pc;

          let connectOpened = false;

          const openControlChannel = () => {
            if (connectOpened || pcPeerRef.current !== senderPeer) return;
            connectOpened = true;
            try {
              const dataConn = senderPeer.connect(targetId, { reliable: true });
              pcConnRef.current = dataConn;
              dataConn.on('open', () => {
                dataConn.send({ type: 'latency', mode: liveRef.current.latency });
              });
              dataConn.on('data', (data) => {
                const msg = data as { type?: string; stats?: StreamStats } | null;
                if (msg?.type === 'tv-stats' && msg.stats) tvStatsRef.current = msg.stats;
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
                // Canal opcional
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

          let dropTimer: number | null = null;
          const checkState = () => {
            if (switchingToRelay || pcCallRef.current !== call) return;
            setPcDiag(buildIceDiag(pc, localEvents));
            const isUp =
              pc.connectionState === 'connected' ||
              pc.iceConnectionState === 'connected' ||
              pc.iceConnectionState === 'completed';

            if (isUp) {
              if (dropTimer !== null) window.clearTimeout(dropTimer);
              dropTimer = null;
              retries = 0;
              if (!connected) {
                connected = true;
                everUp = true;
                // Si High/Main no decodifica en la tele, volver solo a Baseline
                if (forcedCodec === 'h264-high') {
                  pcTuneTimersRef.current.push(
                    window.setTimeout(() => {
                      if (pcCallRef.current === call && tvStatsRef.current?.frames === 0) {
                        forcedCodec = 'h264-baseline';
                        reconnect();
                      }
                    }, 9000),
                  );
                }
                clearWatchdog();
                setPcStatus('sharing');
                void tuneSenders(pc, preset, liveRef.current);
                [500, 2000, 5000].forEach((delay) => {
                  const timer = window.setTimeout(() => {
                    if (pcCallRef.current === call) {
                      void tuneSenders(pc, preset, liveRef.current);
                    }
                  }, delay);
                  pcTuneTimersRef.current.push(timer);
                });
                void updateSenderRoute();
                openControlChannel();
              }
              return;
            }

            if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') {
              if (connected) reconnect();
              else retryRelayOrFail(failMsg);
              return;
            }

            if (connected && pc.connectionState === 'disconnected' && dropTimer === null) {
              dropTimer = window.setTimeout(() => {
                if (pcCallRef.current === call && pc.connectionState !== 'connected') reconnect();
              }, 5000);
            }
          };

          pc.addEventListener('icecandidate', (ev) => {
            if (switchingToRelay || pcCallRef.current !== call || !ev.candidate) return;
            addCandidateLine(localEvents, ev.candidate.candidate);
            setPcDiag(buildIceDiag(pc, localEvents));
          });

          pc.addEventListener('connectionstatechange', checkState);
          pc.addEventListener('iceconnectionstatechange', checkState);
        }

        call.on('close', () => {
          if (!switchingToRelay && pcCallRef.current === call) {
            if (connected) {
              reconnect();
            } else {
              retryRelayOrFail('La tele cerró la conexión antes de mostrar imagen.');
            }
          }
        });

        call.on('error', () => {
          if (!switchingToRelay && pcCallRef.current === call) {
            retryRelayOrFail('Se perdió la conexión con la pantalla receptora.');
          }
        });
      });

      senderPeer.on('error', (err) => {
        if (switchingToRelay || pcPeerRef.current !== senderPeer) return;
        // Con vídeo P2P activo, un fallo de señalización no debe cortarlo
        if (connected) return;
        if (everUp) {
          reconnect();
          return;
        }
        if (err.type === 'peer-unavailable') {
          clearWatchdog();
          stopSharing(false, true);
          setPcStatus('error');
          setPcError('No se encontró ninguna pantalla con ese código. Comprueba que la web siga abierta allí.');
        } else if (err.type === 'webrtc') {
          retryRelayOrFail('WebRTC está bloqueado en este navegador o por una extensión/VPN.');
        } else {
          clearWatchdog();
          stopSharing(false, true);
          setPcStatus('error');
          setPcError('Error de señalización con PeerJS. Espera un segundo e inténtalo de nuevo.');
        }
      });
    };

    attemptConnection('all');
  };

  const toggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    isMutedRef.current = nextMuted;
    const video = videoRef.current;
    if (video) {
      video.muted = nextMuted;
      if (!nextMuted) {
        video.volume = 1;
        video
          .play()
          .then(() => setAutoplayBlocked(false))
          .catch(() => {});
      }
    }
  };

  const cycleLatencyMode = () => {
    setLatencyMode((prev) => (prev === 'gaming' ? 'balanced' : prev === 'balanced' ? 'smooth' : 'gaming'));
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
        className="tv-stage relative h-screen w-screen overflow-hidden bg-black select-none"
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          muted={isMuted}
          onLoadedData={(e) => {
            if (e.currentTarget.videoWidth > 0) setHasVideoFrame(true);
          }}
          onPlaying={(e) => {
            if (e.currentTarget.videoWidth > 0) setHasVideoFrame(true);
          }}
          onResize={(e) => {
            if (e.currentTarget.videoWidth > 0) setHasVideoFrame(true);
          }}
          className={`tv-video h-full w-full ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
        />

        {!hasVideoFrame && (
          <div className="fixed inset-0 flex flex-col items-center justify-center bg-[#0d1117]/95 p-6 text-center text-white">
            <p className="text-xl font-semibold">Conectando imagen en la tele...</p>
            <p className="mt-3 max-w-2xl break-words rounded-lg border border-slate-700 bg-black px-4 py-3 font-mono text-xs text-slate-200 sm:text-sm">
              {tvDiag}
            </p>
            <button
              type="button"
              onClick={() => clearTvSession(true, 'Cancelado desde la tele.')}
              className="mt-5 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-red-500"
            >
              Cancelar y volver al código
            </button>
          </div>
        )}

        {hasVideoFrame && <TvStatsBadge callRef={tvCallRef} connRef={tvConnRef} visible={showStats} />}

        {hasVideoFrame && autoplayBlocked && (
          <div className="fixed top-4 right-4 rounded-xl border border-amber-500/50 bg-amber-950/90 px-4 py-2.5 text-xs font-medium text-amber-200 sm:text-sm">
            Pulsa OK en el mando o clic para activar el audio
          </div>
        )}

        {hasVideoFrame && (
          <div
            ref={controlsRef}
            className="fixed right-4 bottom-4 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-white/15 bg-black/80 p-2"
          >
            <button
              type="button"
              data-mute-toggle="true"
              onClick={toggleMute}
              className={`rounded-lg px-3 py-2 text-xs font-medium text-white transition sm:text-sm ${
                isMuted ? 'bg-amber-600 hover:bg-amber-500' : 'bg-white/10 hover:bg-white/20'
              }`}
            >
              {isMuted ? 'Activar sonido' : 'Silenciar'}
            </button>
            <button
              type="button"
              onClick={cycleLatencyMode}
              className="rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/20 sm:text-sm"
            >
              {LATENCY_LABELS[latencyMode]}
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
              onClick={() => clearTvSession(true, 'Desconectado manualmente.')}
              className="rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-red-500 sm:text-sm"
            >
              Desconectar
            </button>
          </div>
        )}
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
              {turnActive ? 'TURN activo (cualquier red)' : 'Solo P2P directo (mismo Wi-Fi)'}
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
            <h2 className="text-sm font-semibold text-white">Servidor TURN (opcional)</h2>
            <p className="mt-1 text-xs text-slate-400">
              Solo necesario si usas redes Wi-Fi distintas o 4G/5G. Pega URLs separadas por comas.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              <input
                type="text"
                placeholder="turn:servidor:80, turns:servidor:443?transport=tcp"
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

            <p className="mt-3 break-words rounded-lg border border-slate-800/90 bg-[#0b0f17] px-3 py-2 font-mono text-xs text-slate-300">
              Estado: {tvDiag}
            </p>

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
                Este navegador no permite emitir pantalla (habitual en móviles iOS/Android). Úsalo como receptor o abre la web en un PC para emitir.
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
              Calidad y FPS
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

            <label htmlFor="codec-select" className="mt-3 block text-sm font-medium text-slate-300">
              Códec de vídeo
            </label>
            <select
              id="codec-select"
              value={codecPref}
              disabled={pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing'}
              style={{ colorScheme: 'dark' }}
              onChange={(e) => setCodecPref(e.target.value as CodecPref)}
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-[#0b0f17] px-3 py-2.5 text-sm text-white outline-none focus:border-slate-400 disabled:opacity-60"
            >
              <option value="h264-baseline">H.264 Baseline (confirmado en tu Smart TV)</option>
              <option value="h264-high">H.264 High / Main (más nitidez en gaming)</option>
              <option value="auto">Automático (a veces da más FPS en PC/móvil)</option>
              <option value="vp8">VP8 (en tu Hisense da pantalla negra)</option>
            </select>

            <div className="mt-3 space-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={includeAudio}
                  disabled={pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing'}
                  onChange={(e) => setIncludeAudio(e.target.checked)}
                  className="h-4 w-4 accent-white"
                />
                Incluir audio estéreo 48 kHz (activado por defecto)
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={boostSdp}
                  disabled={pcStatus === 'connecting' || pcStatus === 'retrying' || pcStatus === 'sharing'}
                  onChange={(e) => setBoostSdp(e.target.checked)}
                  className="h-4 w-4 accent-white"
                />
                Arranque rápido de bitrate (desactívalo si la imagen falla)
              </label>
            </div>

            {pcDiag && (
              <p className="mt-3 break-words rounded-lg border border-slate-800/90 bg-[#0b0f17] px-3 py-2 font-mono text-xs text-slate-300">
                {pcDiag}
              </p>
            )}

            {supportsScreenCapture && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => void handleUnlockLocalIp()}
                  className="w-full rounded-lg border border-slate-700 bg-slate-800/50 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  Desbloquear IP local para TV (si sale .local y IPv4:0)
                </button>
                {ipUnlockMsg && (
                  <p className="mt-1.5 text-xs text-slate-400">{ipUnlockMsg}</p>
                )}
              </div>
            )}

            {pcError && (
              <div className="mt-4 rounded-xl border border-red-900/80 bg-red-950/60 px-4 py-3 text-sm text-red-300">
                {pcError}
              </div>
            )}

            {pcStatus === 'connecting' && (
              <div className="mt-4 rounded-xl border border-slate-700 bg-slate-800/70 px-4 py-3 text-sm text-slate-200">
                Conectando por P2P directo...
              </div>
            )}

            {pcStatus === 'retrying' && (
              <div className="mt-4 rounded-xl border border-amber-800 bg-amber-950/60 px-4 py-3 text-sm text-amber-200">
                Reconectando sin detener la captura...
              </div>
            )}

            {pcStatus === 'sharing' && (
              <div className="mt-4 rounded-xl border border-emerald-900/80 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-300">
                Compartiendo en directo{pcRoute ? ` (${pcRoute})` : ''}.
              </div>
            )}

            {pcStatus === 'sharing' && (
              <PcPanel
                pcRef={pcRtcRef}
                connRef={pcConnRef}
                liveRef={liveRef}
                tvStatsRef={tvStatsRef}
                preset={QUALITY_PRESETS.find((p) => p.id === qualityId) ?? QUALITY_PRESETS[0]}
              />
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
            Para jugar en LAN: 1080p · 60 fps Gaming Ultra, H.264 High/Baseline y Buffer Gaming en la TV.
          </p>
        </section>
      </main>
    </div>
  );
}

export default App;
