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

interface PeerMediaConnection {
  peerConnection?: RTCPeerConnection;
  answer(stream?: MediaStream): void;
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
  call(peerId: string, stream: MediaStream): PeerMediaConnection;
  connect(peerId: string, options?: { reliable?: boolean }): PeerDataConnection;
  reconnect(): void;
  destroy(): void;
}

interface PeerOptions {
  debug?: number;
  config?: RTCConfiguration;
}

type PeerConstructor = new (id?: string, options?: PeerOptions) => PeerInstance;

declare global {
  interface Window {
    Peer?: PeerConstructor;
  }
}

const PEER_PREFIX = 'screencast-tv-';
const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

type TvStatus = 'loading' | 'ready' | 'receiving' | 'error';
type PcStatus = 'idle' | 'connecting' | 'sharing' | 'error';

function generateSixDigitCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function waitForPeerJs(timeoutMs = 10000): Promise<PeerConstructor> {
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

async function tuneVideoSender(pc: RTCPeerConnection): Promise<void> {
  try {
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) return;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = 8_000_000;
    params.encodings[0].maxFramerate = 60;
    await sender.setParameters(params);
  } catch {
    // Algunos navegadores no permiten modificar parámetros WebRTC manualmente.
  }
}

export function App() {
  const [tvCode, setTvCode] = useState<string>('');
  const [tvStatus, setTvStatus] = useState<TvStatus>('loading');
  const [tvError, setTvError] = useState<string>('');
  const [tvRetry, setTvRetry] = useState<number>(0);
  const [isMuted, setIsMuted] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const [inputCode, setInputCode] = useState<string>('');
  const [pcStatus, setPcStatus] = useState<PcStatus>('idle');
  const [pcError, setPcError] = useState<string>('');

  const tvPeerRef = useRef<PeerInstance | null>(null);
  const tvCallRef = useRef<PeerMediaConnection | null>(null);
  const tvConnRef = useRef<PeerDataConnection | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);

  const pcPeerRef = useRef<PeerInstance | null>(null);
  const pcCallRef = useRef<PeerMediaConnection | null>(null);
  const pcConnRef = useRef<PeerDataConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);

  const clearTvSession = useCallback((notifyPc = false) => {
    if (notifyPc && tvConnRef.current) {
      try {
        tvConnRef.current.send({ type: 'tv-closed' });
      } catch {
        // Ignorar si ya está cerrado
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
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    setTvStatus((prev) => (prev === 'receiving' ? 'ready' : prev));
  }, []);

  const stopSharing = useCallback((notifyTv = true) => {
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
        // Ignorar si la conexión ya se perdió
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
      window.setTimeout(() => {
        oldConn?.close();
        if (oldPeer && !oldPeer.destroyed) {
          oldPeer.destroy();
        }
      }, notifyTv ? 150 : 0);
    }

    setPcStatus('idle');
    setPcError('');
  }, []);

  // Inicializar modo Televisor: genera el código de 6 dígitos y queda esperando la llamada del PC.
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

        const createWithCode = () => {
          if (cancelled) return;
          const candidateCode = generateSixDigitCode();
          const peer = new PeerCtor(PEER_PREFIX + candidateCode, {
            config: { iceServers: ICE_SERVERS },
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
            // Respuesta solo de recepción (la tele no envía cámara ni pantalla).
            call.answer();

            call.on('stream', (stream) => {
              if (cancelled || tvCallRef.current !== call) return;
              remoteStreamRef.current = stream;
              setIsMuted(true);
              setTvStatus('receiving');

              const videoTrack = stream.getVideoTracks()[0];
              if (videoTrack) {
                videoTrack.onended = () => {
                  if (tvCallRef.current === call) {
                    clearTvSession(false);
                  }
                };
              }
            });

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

            const pc = call.peerConnection;
            if (pc) {
              pc.addEventListener('connectionstatechange', () => {
                if (
                  tvCallRef.current === call &&
                  (pc.connectionState === 'failed' || pc.connectionState === 'closed')
                ) {
                  clearTvSession(false);
                }
              });
            }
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
            if (err.type === 'unavailable-id' && attempts < 5) {
              attempts += 1;
              peer.destroy();
              createWithCode();
              return;
            }
            if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
              setTvError('Sin conexión con el servidor de emparejamiento. Pulsa Reintentar.');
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
  }, [tvRetry, clearTvSession]);

  // Conectar el stream recibido al elemento <video> en cuanto esté montado.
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
  }, [tvStatus, isMuted]);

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
    };
  }, [stopSharing]);

  const handleStartSharing = async () => {
    const cleanCode = inputCode.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setPcStatus('error');
      setPcError('Introduce un código válido de 6 dígitos.');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setPcStatus('error');
      setPcError('Este navegador no permite compartir pantalla (usa Chrome/Edge por HTTPS).');
      return;
    }

    stopSharing(false);
    setPcError('');

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 60 },
        },
        audio: true,
      });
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
      (videoTrack as MediaStreamTrack & { contentHint?: string }).contentHint = 'motion';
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
        config: { iceServers: ICE_SERVERS },
      });
      pcPeerRef.current = senderPeer;

      senderPeer.on('open', () => {
        if (pcPeerRef.current !== senderPeer) {
          senderPeer.destroy();
          return;
        }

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

        const call = senderPeer.call(targetId, stream);
        pcCallRef.current = call;

        const pc = call.peerConnection;
        if (pc) {
          const checkState = () => {
            if (pcCallRef.current !== call) return;
            const connected =
              pc.connectionState === 'connected' ||
              pc.iceConnectionState === 'connected' ||
              pc.iceConnectionState === 'completed';

            if (connected) {
              setPcStatus('sharing');
              void tuneVideoSender(pc);
            } else if (
              pc.connectionState === 'failed' ||
              pc.iceConnectionState === 'failed'
            ) {
              stopSharing(false);
              setPcStatus('error');
              setPcError('No se pudo establecer el vídeo P2P. Comprueba que ambos estén en la misma red Wi-Fi.');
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
            setPcError('Se perdió la conexión con el televisor.');
          }
        });
      });

      senderPeer.on('error', (err) => {
        if (pcPeerRef.current !== senderPeer) return;
        stopSharing(false);
        setPcStatus('error');
        if (err.type === 'peer-unavailable') {
          setPcError('No se encontró ningún televisor con ese código. Revisa que la web esté abierta en la tele.');
        } else {
          setPcError('Error de conexión con el servidor. Espera un segundo e inténtalo de nuevo.');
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
    videoContainerRef.current?.requestFullscreen?.().catch(() => {});
  };

  if (tvStatus === 'receiving') {
    return (
      <div
        ref={videoContainerRef}
        className="relative h-screen w-screen overflow-hidden bg-black"
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isMuted}
          className="h-full w-full object-contain"
        />
        <div className="fixed right-4 bottom-4 flex items-center gap-2 rounded-xl border border-white/15 bg-black/70 p-2 backdrop-blur-md">
          <button
            type="button"
            onClick={toggleMute}
            className="rounded-lg bg-white/10 px-3 py-2 text-sm font-medium text-white transition hover:bg-white/20"
          >
            {isMuted ? 'Activar sonido' : 'Silenciar'}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="rounded-lg bg-white/10 px-3 py-2 text-sm font-medium text-white transition hover:bg-white/20"
          >
            {isFullscreen ? 'Salir pantalla completa' : 'Pantalla completa'}
          </button>
          <button
            type="button"
            onClick={() => clearTvSession(true)}
            className="rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-red-500"
          >
            Desconectar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0d1117] text-slate-100">
      <header className="mx-auto max-w-5xl border-b border-slate-800 px-6 py-5">
        <h1 className="text-xl font-semibold tracking-tight text-white">ScreenCast TV</h1>
      </header>

      <main className="mx-auto grid max-w-5xl grid-cols-1 gap-6 px-6 py-12 md:grid-cols-2">
        {/* Tarjeta Televisor */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#151b26] p-8 shadow-xl">
          <div>
            <p className="text-sm font-medium text-slate-400">Televisor</p>
            <h2 className="mt-1 text-2xl font-bold text-white">Código de esta pantalla</h2>

            <div className="mt-8 flex min-h-24 flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#0b0f17] px-4 py-6">
              {tvStatus === 'ready' && tvCode ? (
                <span className="font-mono text-4xl font-bold tracking-[0.35em] text-white sm:text-5xl">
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
          </div>

          <p className="mt-8 text-sm text-slate-400">
            Introduce este código en tu ordenador para ver la pantalla aquí a 1080p y 60 fps.
          </p>
        </section>

        {/* Tarjeta Ordenador */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#151b26] p-8 shadow-xl">
          <div>
            <p className="text-sm font-medium text-slate-400">Ordenador</p>
            <h2 className="mt-1 text-2xl font-bold text-white">Compartir pantalla</h2>

            <label htmlFor="tv-code-input" className="mt-6 block text-sm font-medium text-slate-300">
              Código de la tele
            </label>
            <input
              id="tv-code-input"
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              value={inputCode}
              disabled={pcStatus === 'connecting' || pcStatus === 'sharing'}
              onChange={(e) => {
                setInputCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (pcStatus === 'error') {
                  setPcStatus('idle');
                  setPcError('');
                }
              }}
              className="mt-2 w-full rounded-xl border border-slate-700 bg-[#0b0f17] px-4 py-4 text-center font-mono text-2xl font-semibold tracking-[0.3em] text-white outline-none transition placeholder:text-slate-600 focus:border-slate-400 disabled:opacity-60"
            />

            {pcError && (
              <div className="mt-4 rounded-xl border border-red-900/80 bg-red-950/60 px-4 py-3 text-sm text-red-300">
                {pcError}
              </div>
            )}

            {pcStatus === 'connecting' && (
              <div className="mt-4 rounded-xl border border-slate-700 bg-slate-800/70 px-4 py-3 text-sm text-slate-200">
                Conectando con la tele...
              </div>
            )}

            {pcStatus === 'sharing' && (
              <div className="mt-4 rounded-xl border border-emerald-900/80 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-300">
                Compartiendo pantalla en directo.
              </div>
            )}

            {pcStatus === 'connecting' || pcStatus === 'sharing' ? (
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
                onClick={() => void handleStartSharing()}
                className="mt-5 w-full rounded-xl bg-white px-4 py-4 text-base font-semibold text-slate-950 transition hover:bg-slate-200"
              >
                Compartir pantalla
              </button>
            )}
          </div>

          <p className="mt-8 text-sm text-slate-400">
            Escribe el código que ves en tu televisor y selecciona la pantalla completa.
          </p>
        </section>
      </main>
    </div>
  );
}

export default App;
