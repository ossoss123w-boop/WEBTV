import { useEffect, useRef, type FormEvent } from 'react';
import { Monitor, Tv } from 'lucide-react';
import { useScreenCast } from './hooks/useScreenCast';

export default function App() {
  const {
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
  } = useScreenCast();

  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !remoteStream) return;

    videoEl.srcObject = remoteStream;
    const playPromise = videoEl.play();
    if (playPromise) {
      playPromise.catch(() => {
        videoEl.muted = true;
        void videoEl.play().catch(() => {});
      });
    }

    return () => {
      videoEl.srcObject = null;
    };
  }, [remoteStream]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void startCasting();
  };

  if (remoteStream) {
    return (
      <main className="fixed inset-0 bg-black flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          onClick={() => {
            if (videoRef.current && videoRef.current.muted) {
              videoRef.current.muted = false;
            }
          }}
          data-testid="tv-stream-video"
          className="w-full h-full object-contain"
        />
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0D10] text-slate-100 flex flex-col">
      <header className="w-full max-w-5xl mx-auto px-6 py-6 flex items-center justify-between gap-8 border-b border-[#1E242E]">
        <span className="font-display text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0">
          ScreenCast TV
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
          <section
            aria-labelledby="tv-code-heading"
            className="bg-[#14181F] border border-[#242A35] rounded-2xl p-8 sm:p-10 flex flex-col justify-between gap-8"
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2.5 text-slate-400">
                <Tv className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span className="text-sm font-medium">Televisor</span>
              </div>
              <h1
                id="tv-code-heading"
                className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white"
              >
                Código de esta pantalla
              </h1>
            </div>

            <div className="bg-[#0B0D10] border border-[#242A35] rounded-xl px-6 py-8 flex items-center justify-center">
              <output
                aria-label="Código de televisión"
                data-testid="tv-code-display"
                className="font-code text-5xl sm:text-6xl font-bold tracking-[0.22em] text-white select-all"
              >
                {tvCode || (wsConnected ? '······' : '······')}
              </output>
            </div>

            <p className="text-sm text-slate-400 leading-relaxed">
              Introduce este código en tu ordenador para ver la pantalla aquí a 1080p y 60 fps.
            </p>
          </section>

          <section
            aria-labelledby="pc-cast-heading"
            className="bg-[#14181F] border border-[#242A35] rounded-2xl p-8 sm:p-10 flex flex-col justify-between gap-8"
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2.5 text-slate-400">
                <Monitor className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span className="text-sm font-medium">Ordenador</span>
              </div>
              <h2
                id="pc-cast-heading"
                className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white"
              >
                Compartir pantalla
              </h2>
            </div>

            {castStatus === 'idle' ? (
              <form onSubmit={handleSubmit} className="space-y-5" noValidate>
                <div className="space-y-2">
                  <label
                    htmlFor="tv-code-input"
                    className="block text-sm font-medium text-slate-300"
                  >
                    Código de la tele
                  </label>
                  <input
                    id="tv-code-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="000000"
                    value={inputCode}
                    onChange={(e) => updateInputCode(e.target.value)}
                    className="w-full bg-[#0B0D10] border border-[#2D3543] focus:border-white focus:outline-none rounded-xl px-5 py-4 font-code text-3xl tracking-[0.22em] text-center text-white placeholder:text-slate-600 transition-colors"
                  />
                </div>

                {error && (
                  <p
                    role="alert"
                    className="text-sm text-red-400 bg-red-950/40 border border-red-900/60 rounded-xl px-4 py-3"
                  >
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  className="w-full py-4 px-6 rounded-xl bg-white text-[#0B0D10] font-medium text-base hover:bg-slate-200 active:bg-slate-300 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  Compartir pantalla
                </button>
              </form>
            ) : (
              <div className="space-y-6">
                <div className="bg-[#0B0D10] border border-[#242A35] rounded-xl px-6 py-6 space-y-1">
                  <p className="text-sm text-slate-400">
                    {castStatus === 'connecting'
                      ? 'Conectando con la tele'
                      : 'Compartiendo pantalla en la tele'}
                  </p>
                  <p className="font-code text-3xl font-semibold tracking-[0.18em] text-white">
                    {activeTargetCode}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={stopCasting}
                  className="w-full py-4 px-6 rounded-xl bg-red-600 text-white font-medium text-base hover:bg-red-500 active:bg-red-700 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
                >
                  Dejar de compartir
                </button>
              </div>
            )}

            <p className="text-sm text-slate-400 leading-relaxed">
              Escribe el código que ves en tu televisor y selecciona la pantalla completa.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
