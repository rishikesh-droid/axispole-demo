import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Box,
  Camera,
  Check,
  CheckCircle2,
  Download,
  Lock,
  LogIn,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { ModalId, PoleRigConfig, PriceTierId } from '../types/pole';
import {
  formatFeetInches,
  formatUsdExact,
  type XPoleQuoteSummary,
} from '../data/xpoleCatalog';
import type { CadFormat } from '../three/cadExporter';

interface ModalsProps {
  activeModal: ModalId;
  onClose: () => void;
  onOpenModal?: (modal: ModalId) => void;
  config: PoleRigConfig;
  quote: XPoleQuoteSummary;
  onChangePriceTier: (tier: PriceTierId) => void;
  onExportCAD: (format: CadFormat) => Promise<{ filename: string; bytes: number }>;
  onGenerateUSDZUrl: () => Promise<string>;
  onCaptureSnapshot: () => string | null;
  onStartArCamera: () => void;
}

interface GroupedQuoteRow {
  key: string;
  poleName: string;
  finishLabel: string;
  heightLabel: string;
  unitPriceUsd: number;
  qty: number;
  totalUsd: number;
  available: boolean;
}

export function Modals({
  activeModal,
  onClose,
  config,
  quote,
  onExportCAD,
  onCaptureSnapshot,
}: ModalsProps) {
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<CadFormat | null>(null);

  // Wholesale Account Login form state
  const [wholesaleEmail, setWholesaleEmail] = useState('');
  const [wholesaleAccountId, setWholesaleAccountId] = useState('');
  const [wholesaleMessage, setWholesaleMessage] = useState<string | null>(null);

  // Request Quote form state
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [humanVerified, setHumanVerified] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);

  useEffect(() => {
    setExportStatus(null);
    setFormError(null);
    setSubmittedRef(null);
    setWholesaleMessage(null);
    setHumanVerified(true);
  }, [activeModal]);

  const groupedQuoteRows = useMemo<GroupedQuoteRow[]>(() => {
    const map = new Map<string, GroupedQuoteRow>();
    for (const line of quote.lines) {
      const partId = line.resolution.part.id;
      const poleName = partId === '125' ? '125 (Standard)' : partId;
      const rawFt = line.heightCm / 30.48;
      const snappedFt = Math.abs(rawFt - Math.round(rawFt)) < 0.015 ? Math.round(rawFt) : rawFt;
      const heightLabel =
        config.heightUnit === 'mm' ? `${line.heightMm} mm` : `${snappedFt.toFixed(2)} ft`;
      const unitPriceUsd = line.lineRetailUsd;
      const key = `${poleName}|${line.finishLabel}|${heightLabel}|${unitPriceUsd}|${line.resolution.available}`;
      const existing = map.get(key);
      if (existing) {
        existing.qty += 1;
        existing.totalUsd = Number((existing.unitPriceUsd * existing.qty).toFixed(2));
      } else {
        map.set(key, {
          key,
          poleName,
          finishLabel: line.finishLabel,
          heightLabel,
          unitPriceUsd,
          qty: 1,
          totalUsd: unitPriceUsd,
          available: line.resolution.available,
        });
      }
    }
    return Array.from(map.values());
  }, [quote.lines, config.heightUnit]);

  if (activeModal === 'none' || activeModal === 'install-demo') return null;

  const handleCadExport = async (format: CadFormat) => {
    setExportingFormat(format);
    setExportStatus(null);
    try {
      const res = await onExportCAD(format);
      const kb = (res.bytes / 1024).toFixed(1);
      setExportStatus(`Exported ${res.filename} (${kb} KB)`);
    } catch (err) {
      setExportStatus(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleDownloadSnapshot = () => {
    const dataUrl = onCaptureSnapshot();
    if (!dataUrl) {
      setExportStatus('Unable to capture 3D viewport snapshot.');
      return;
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `xpole-room-${config.finish}-${config.ceilingHeightCm}cm.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setExportStatus('Saved 3D room PNG snapshot.');
  };

  const handleSubmitQuote = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = customerName.trim();
    const trimmedEmail = customerEmail.trim();
    if (!trimmedName) {
      setFormError('Please enter your name.');
      return;
    }
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Please enter a valid email address.');
      return;
    }
    if (!humanVerified) {
      setFormError('Please complete the verification check before submitting.');
      return;
    }
    if (!quote.allAvailable) {
      setFormError(
        'One or more poles use a finish unavailable at that height. Switch finishes in Pole tab before submitting.'
      );
      return;
    }
    setFormError(null);
    const code = `XP-${Date.now().toString(36).toUpperCase().slice(-6)}`;
    setSubmittedRef(code);
  };

  // ==================== 1. REQUEST QUOTE MODAL (Matches Build A Pole Reference) ====================
  if (activeModal === 'quote') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/65 p-4 sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-heading"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          data-testid="quote-modal-content"
          className="relative w-full max-w-[760px] max-h-[90vh] overflow-y-auto rounded-2xl bg-white text-stone-950 shadow-2xl border border-stone-200/80 p-6 sm:p-8"
        >
          {/* Close Button */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="absolute right-4 top-4 p-2 rounded-lg text-stone-800 hover:bg-stone-100 transition-colors"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>

          {/* Title & Required Fields Note */}
          <div className="pr-8">
            <h2
              id="modal-heading"
              className="text-2xl sm:text-[28px] font-extrabold tracking-tight text-stone-950 leading-tight"
            >
              Build A Pole
            </h2>
            <p className="mt-1.5 text-xs sm:text-[13px] text-stone-700">
              <span className="text-rose-600 font-bold">*</span> indicates required fields
            </p>
          </div>

          {submittedRef ? (
            <div
              className="mt-6 p-5 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-950 space-y-2.5"
              data-testid="quote-submitted-banner"
            >
              <div className="flex items-center gap-2 font-bold text-sm">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" aria-hidden="true" />
                <span>Quotation Request Submitted · Ref #{submittedRef}</span>
              </div>
              <p className="text-xs sm:text-sm text-emerald-900">
                Thank you, <strong>{customerName}</strong>. Your Build A Pole configuration totaling{' '}
                <strong>{formatUsdExact(quote.retailTotalUsd)}</strong> has been recorded for{' '}
                <strong>{customerEmail}</strong>.
              </p>
              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2 rounded-lg bg-[#7c4dff] hover:bg-[#6d3cf5] text-white text-xs font-bold uppercase tracking-wide"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmitQuote} className="mt-5 space-y-5">
              {/* Two-column Name & Email Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="quote-name"
                    className="block text-xs font-bold text-stone-700 mb-1.5"
                  >
                    Name<span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="quote-name"
                    data-testid="quote-name-input"
                    type="text"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Your full name"
                    className="w-full rounded-md border border-stone-300 bg-[#f3f3f4] px-3.5 py-2.5 text-sm font-semibold text-stone-800 placeholder:font-normal placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#7c4dff]/40 focus:border-[#7c4dff]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="quote-email"
                    className="block text-xs font-bold text-stone-700 mb-1.5"
                  >
                    Your email address<span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="quote-email"
                    data-testid="quote-email-input"
                    type="email"
                    required
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-md border border-stone-300 bg-[#f3f3f4] px-3.5 py-2.5 text-sm font-semibold text-stone-800 placeholder:font-normal placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#7c4dff]/40 focus:border-[#7c4dff]"
                  />
                </div>
              </div>

              {/* Lavender-Tinted "Your configuration" Summary Box */}
              <div
                className="rounded-xl border border-[#c8baf7] bg-[#f8f6ff] p-4 sm:p-6"
                data-testid="quote-configuration-card"
              >
                <h3 className="text-[15px] font-bold text-stone-950 mb-4">Your configuration</h3>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-stone-200/90 text-[11px] font-bold uppercase tracking-wider text-stone-500">
                        <th className="pb-2.5 pr-3">Pole</th>
                        <th className="pb-2.5 px-3">Finish</th>
                        <th className="pb-2.5 px-3">Height</th>
                        <th className="pb-2.5 px-3">Unit</th>
                        <th className="pb-2.5 px-3">Qty</th>
                        <th className="pb-2.5 pl-3 text-right sm:text-left">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200/75 text-[13px] sm:text-sm text-stone-900">
                      {groupedQuoteRows.map((row) => (
                        <tr key={row.key}>
                          <td className="py-3.5 pr-3 font-medium whitespace-nowrap">
                            {row.poleName}
                          </td>
                          <td className="py-3.5 px-3 whitespace-nowrap">{row.finishLabel}</td>
                          <td className="py-3.5 px-3 font-mono text-[13px] tabular-nums whitespace-nowrap">
                            {row.heightLabel}
                          </td>
                          <td className="py-3.5 px-3 font-mono text-[13px] tabular-nums whitespace-nowrap">
                            {row.available ? formatUsdExact(row.unitPriceUsd) : 'N/A'}
                          </td>
                          <td className="py-3.5 px-3 font-mono text-[13px] tabular-nums">
                            {row.qty}
                          </td>
                          <td className="py-3.5 pl-3 font-mono text-[13px] tabular-nums text-right sm:text-left whitespace-nowrap">
                            {row.available ? formatUsdExact(row.totalUsd) : 'Unavailable'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-stone-200/90 text-sm font-extrabold text-stone-950">
                        <td colSpan={5} className="pt-3.5 pr-3">
                          Total
                        </td>
                        <td
                          className="pt-3.5 pl-3 font-mono tabular-nums text-right sm:text-left whitespace-nowrap"
                          data-testid="quote-modal-total"
                        >
                          {formatUsdExact(quote.retailTotalUsd)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {!quote.allAvailable && (
                <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {quote.unavailableCount} pole configuration is unavailable in the selected
                    finish at its current height. Adjust the finish in the Pole tab before
                    submitting.
                  </span>
                </div>
              )}

              {formError && (
                <p className="text-xs text-rose-600 font-semibold" role="alert">
                  {formError}
                </p>
              )}

              {/* Right-Aligned Verification Widget + Purple SUBMIT CTA */}
              <div className="flex flex-col items-end gap-4 pt-1">
                <button
                  type="button"
                  onClick={() => setHumanVerified((v) => !v)}
                  aria-pressed={humanVerified}
                  data-testid="quote-human-verify"
                  className="w-full sm:w-[292px] rounded-md border border-stone-300 bg-white px-4 py-3 flex items-center justify-between gap-3 text-left hover:border-stone-400 transition-colors"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                        humanVerified
                          ? 'bg-emerald-600 text-white'
                          : 'border-2 border-stone-300 bg-stone-50 text-transparent'
                      }`}
                    >
                      <Check className="w-4 h-4 stroke-[3]" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-medium text-stone-800">
                      {humanVerified ? 'Success!' : 'Verify you are human'}
                    </span>
                  </span>

                  <span className="flex flex-col items-end leading-tight shrink-0">
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold tracking-wide text-stone-700">
                      <ShieldCheck className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
                      <span>PROTECTED</span>
                    </span>
                    <span className="text-[9.5px] text-stone-500 underline-offset-2">
                      Privacy · Help
                    </span>
                  </span>
                </button>

                <button
                  type="submit"
                  data-testid="quote-submit-btn"
                  className="px-9 py-3 rounded-lg bg-[#7c4dff] hover:bg-[#6c3cf0] active:scale-[0.98] text-white text-sm font-extrabold tracking-wide uppercase shadow-sm transition-all"
                >
                  SUBMIT
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    );
  }

  // ==================== 2. EXPORT (.GLB + SAVE AS PNG ONLY) & WHOLESALE LOGIN ====================
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/65 p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-heading"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl max-h-[88vh] flex flex-col rounded-2xl border border-white/25 bg-[#faf9f6]/95 backdrop-blur-2xl text-stone-900 shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-stone-200/80 flex items-center justify-between gap-4 bg-white/85 backdrop-blur-md">
          <div>
            <h2 id="modal-heading" className="text-base sm:text-lg font-bold tracking-tight">
              {activeModal === 'export-ar' && 'Export 3D Model & PNG Snapshot'}
              {activeModal === 'wholesale-login' && 'X-POLE Wholesale Account Login'}
            </h2>
            <p className="text-xs text-stone-600 mt-0.5">
              Room {config.roomWidthM.toFixed(1)}m × {config.roomDepthM.toFixed(1)}m · Ceiling{' '}
              <span className="font-mono tabular-nums">
                {formatFeetInches(config.ceilingHeightCm)} ({config.ceilingHeightCm * 10}mm)
              </span>{' '}
              · {quote.lines.length} {quote.lines.length === 1 ? 'Pole' : 'Poles'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg text-stone-500 hover:text-stone-950 hover:bg-stone-100 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* EXPORT MODAL: ONLY .GLB AND SAVE AS PNG */}
          {activeModal === 'export-ar' && (
            <div className="space-y-4" data-testid="export-modal-content">
              <p className="text-xs text-stone-600 leading-relaxed">
                Download your configured 3D pole assembly as a 1:1 metric{' '}
                <strong>.glb</strong> model or save a high-resolution <strong>PNG</strong> snapshot
                of the live 3D room view.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  data-testid="export-glb-button"
                  disabled={exportingFormat !== null}
                  onClick={() => handleCadExport('glb')}
                  className="p-4 rounded-xl border border-stone-200 bg-white hover:border-violet-600 hover:bg-violet-50/35 text-left transition-colors flex items-start justify-between gap-3 disabled:opacity-60"
                >
                  <div>
                    <span className="text-xs font-bold text-stone-950 flex items-center gap-1.5">
                      <Box className="w-4 h-4 text-violet-700" aria-hidden="true" />
                      <span>glTF 2.0 Binary (.glb)</span>
                    </span>
                    <span className="block text-[11px] text-stone-600 mt-1.5 leading-snug">
                      PBR materials embedded at 1:1 metric scale for 3D viewers &amp; web.
                    </span>
                  </div>
                  <span className="shrink-0 mt-0.5 text-stone-700">
                    <Download className="w-4 h-4" aria-hidden="true" />
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="export-png-button"
                  disabled={exportingFormat !== null}
                  onClick={handleDownloadSnapshot}
                  className="p-4 rounded-xl border border-stone-200 bg-white hover:border-violet-600 hover:bg-violet-50/35 text-left transition-colors flex items-start justify-between gap-3 disabled:opacity-60"
                >
                  <div>
                    <span className="text-xs font-bold text-stone-950 flex items-center gap-1.5">
                      <Camera className="w-4 h-4 text-violet-700" aria-hidden="true" />
                      <span>Save as PNG (.png)</span>
                    </span>
                    <span className="block text-[11px] text-stone-600 mt-1.5 leading-snug">
                      Capture a clean image of your current 3D pole and room setup.
                    </span>
                  </div>
                  <span className="shrink-0 mt-0.5 text-stone-700">
                    <Download className="w-4 h-4" aria-hidden="true" />
                  </span>
                </button>
              </div>

              {exportStatus && (
                <div
                  role="status"
                  className="px-3.5 py-2.5 rounded-lg border border-teal-200 bg-teal-50 text-teal-900 text-xs font-medium flex items-center gap-2"
                >
                  <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{exportStatus}</span>
                </div>
              )}
            </div>
          )}

          {/* WHOLESALE ACCOUNT LOGIN MODAL */}
          {activeModal === 'wholesale-login' && (
            <form
              data-testid="wholesale-login-modal"
              onSubmit={(e) => {
                e.preventDefault();
                if (!wholesaleEmail.trim() || !wholesaleAccountId.trim()) {
                  setWholesaleMessage(
                    'Please enter both your trade email address and your X-POLE Wholesale Account ID.'
                  );
                  return;
                }
                setWholesaleMessage(
                  'Wholesale authentication requires a verified X-POLE Trade Account backend connection. Contact your X-POLE Wholesale Representative or continue using Retail pricing.'
                );
              }}
              className="space-y-4 max-w-md mx-auto py-2"
            >
              <div className="flex flex-col items-center text-center space-y-2">
                <img
                  src="/assets/aistudio/logo-xpole-removebg-preview_fe7bd6d2.png"
                  alt="X-POLE"
                  className="h-7 w-auto object-contain"
                />
                <p className="text-xs text-stone-600">
                  Log in on a valid X-POLE wholesale or studio trade account to unlock{' '}
                  <strong>Wholesale 20%</strong> and <strong>Wholesale 30%</strong> rates.
                </p>
              </div>

              <div className="space-y-3 p-4 rounded-xl border border-stone-200 bg-white">
                <div>
                  <label
                    htmlFor="wholesale-email"
                    className="block text-[11px] font-semibold text-stone-700 mb-1"
                  >
                    Wholesale Account Email
                  </label>
                  <input
                    id="wholesale-email"
                    type="email"
                    value={wholesaleEmail}
                    onChange={(e) => setWholesaleEmail(e.target.value)}
                    placeholder="buyer@yourstudio.com"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-stone-300 bg-white text-stone-950 focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="wholesale-account-id"
                    className="block text-[11px] font-semibold text-stone-700 mb-1"
                  >
                    X-POLE Partner / Trade ID
                  </label>
                  <input
                    id="wholesale-account-id"
                    type="text"
                    value={wholesaleAccountId}
                    onChange={(e) => setWholesaleAccountId(e.target.value)}
                    placeholder="XP-TRADE-XXXX"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-stone-300 bg-white text-stone-950 font-mono focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                </div>
              </div>

              {wholesaleMessage && (
                <div className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs flex items-start gap-2">
                  <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                  <span>{wholesaleMessage}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-xl border border-stone-300 bg-white hover:bg-stone-100 text-xs font-semibold text-stone-700"
                >
                  Continue with Retail
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-violet-700 hover:bg-violet-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Verify Wholesale Account</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
