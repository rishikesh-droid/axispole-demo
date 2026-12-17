import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { LightingPreset } from '../types/pole';
import { isDarkLighting } from '../utils/poleConfig';

export type ToastTone = 'info' | 'warning' | 'success';

export interface ToastNoticeItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastNoticeProps {
  toast: ToastNoticeItem | null;
  lighting: LightingPreset;
  onDismiss: () => void;
}

export function ToastNotice({ toast, lighting, onDismiss }: ToastNoticeProps) {
  if (!toast) return null;

  const isDark = isDarkLighting(lighting);

  const toneClasses =
    toast.tone === 'warning'
      ? isDark
        ? 'bg-[#261a0e]/92 border-amber-400/50 text-amber-100 shadow-[0_12px_32px_rgba(0,0,0,0.48)]'
        : 'bg-amber-50/95 border-amber-400/75 text-amber-950 shadow-[0_10px_28px_rgba(180,83,9,0.16)]'
      : toast.tone === 'success'
        ? isDark
          ? 'bg-[#0d2219]/92 border-emerald-400/50 text-emerald-100 shadow-[0_12px_32px_rgba(0,0,0,0.48)]'
          : 'bg-emerald-50/95 border-emerald-400/70 text-emerald-950 shadow-[0_10px_28px_rgba(5,150,105,0.14)]'
        : isDark
          ? 'bg-[#171426]/92 border-violet-400/45 text-zinc-100 shadow-[0_12px_32px_rgba(0,0,0,0.48)]'
          : 'bg-white/94 border-violet-300/75 text-stone-900 shadow-[0_10px_28px_rgba(109,40,217,0.14)]';

  const icon =
    toast.tone === 'warning' ? (
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-500" aria-hidden="true" />
    ) : toast.tone === 'success' ? (
      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
    ) : (
      <Info className="w-3.5 h-3.5 shrink-0 text-violet-500" aria-hidden="true" />
    );

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="validation-toast"
      data-tone={toast.tone}
      className={`fixed top-14 sm:top-16 left-1/2 -translate-x-1/2 z-50 max-w-[min(460px,calc(100vw-24px))] px-3 py-2 rounded-xl border backdrop-blur-xl inline-flex items-center gap-2 text-[11.5px] font-medium animate-dock-panel ${toneClasses}`}
    >
      {icon}
      <span className="leading-snug">{toast.message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className={`ml-1 p-0.5 rounded-md transition-colors shrink-0 ${
          isDark ? 'hover:bg-white/10 text-white/70' : 'hover:bg-black/8 text-stone-500'
        }`}
      >
        <X className="w-3 h-3" aria-hidden="true" />
      </button>
    </div>
  );
}
