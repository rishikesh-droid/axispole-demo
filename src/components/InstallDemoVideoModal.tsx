import { useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import type { LightingPreset } from '../types/pole';
import { isDarkLighting } from '../utils/poleConfig';

interface InstallDemoVideoModalProps {
  open: boolean;
  lighting: LightingPreset;
  onClose: () => void;
}

const OFFICIAL_INSTALL_VIDEO_SRC = '/assets/aistudio/xpert_pro_1080_93a2394e.mp4';

export function InstallDemoVideoModal({
  open,
  lighting,
  onClose,
}: InstallDemoVideoModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = 0;
    v.play().catch(() => {
      // Autoplay with sound may be blocked in some browsers; retry muted seamlessly
      v.muted = true;
      setMuted(true);
      v.play().catch(() => {});
    });
  }, [open]);

  if (!open) return null;

  const isDark = isDarkLighting(lighting);
  const cardClass = isDark
    ? 'bg-[#10131e]/95 border-white/15 text-zinc-100 shadow-[0_28px_72px_rgba(0,0,0,0.7)]'
    : 'bg-white/95 border-stone-900/12 text-stone-900 shadow-[0_24px_64px_rgba(15,23,42,0.24)]';
  const dividerClass = isDark ? 'border-white/10' : 'border-stone-900/10';
  const btnIdle = isDark
    ? 'bg-white/[0.08] hover:bg-white/[0.15] border-white/15 text-zinc-100'
    : 'bg-stone-100 hover:bg-stone-200 border-stone-300 text-stone-800';

  const handleReplay = () => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = 0;
    v.play().catch(() => {});
  };

  const handleToggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-5 bg-black/72 backdrop-blur-md animate-dock-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Official X-POLE XPERT Pro Pole Installation Demo"
      data-testid="install-demo-video-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-2xl border overflow-hidden ${cardClass}`}
      >
        {/* Header */}
        <div
          className={`px-3.5 sm:px-5 py-2.5 sm:py-3 border-b flex items-center justify-between gap-2 ${dividerClass}`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-violet-600 text-white flex items-center justify-center shrink-0">
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-bold tracking-tight truncate">
                Official X-POLE XPERT Pro Installation Demo
              </h2>
              <p className={`text-[10.5px] truncate ${isDark ? 'text-zinc-400' : 'text-stone-500'}`}>
                Step-by-step assembly, X-Joint locking &amp; ceiling tensioning guide
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleReplay}
              aria-label="Replay installation video"
              className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${btnIdle}`}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Replay</span>
            </button>
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={muted ? 'Unmute video' : 'Mute video'}
              className={`min-h-[32px] min-w-[32px] px-2 rounded-lg border inline-flex items-center justify-center transition-colors ${btnIdle}`}
            >
              {muted ? (
                <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              data-testid="close-install-demo-video"
              aria-label="Close installation demo"
              className={`min-h-[32px] min-w-[32px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 transition-colors ${btnIdle}`}
            >
              <X className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Close</span>
            </button>
          </div>
        </div>

        {/* Responsive 16:9 Video Stage */}
        <div className="relative bg-black flex-1 min-h-0 flex items-center justify-center">
          <video
            ref={videoRef}
            src={OFFICIAL_INSTALL_VIDEO_SRC}
            controls
            playsInline
            preload="metadata"
            data-testid="official-install-video"
            className="w-full max-h-[74dvh] aspect-video object-contain bg-black"
          />
        </div>
      </div>
    </div>
  );
}
