import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconButton } from "../primitives/IconButton";
import { Icon } from "../primitives/icons";
import "./toast.css";

export type ToastTone = "success" | "info";

export interface ToastApi {
  /** Says something short that needs no answer ("Link copied"). One at a time: a new one replaces the one showing. Never for a failure the person must act on, or anything with a choice in it: those stay inline. */
  readonly show: (text: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
/** `null` when no provider is mounted (a test, or a screen shown on its own): the caller then keeps its inline confirmation. */
export const useToast = (): ToastApi | null => useContext(ToastContext);

interface Shown { readonly id: number; readonly text: string; readonly tone: ToastTone }

const BASE_MS = 3500;
const EXIT_MS = 180;
/** Longer text stays a little longer (reading time), never less than the base. */
export const toastMs = (text: string): number => BASE_MS + Math.max(0, text.length - 40) * 40;

export interface ToastProviderProps {
  /** Accessible name of the close button. */
  readonly dismissLabel: string;
  readonly children: ReactNode;
}

/**
 * In-app notifications: a small card at the top centre, under the safe area, that springs in, waits a few seconds and leaves.
 * One at a time; a polite live region (never an alert); pauses while hovered or focused; closes on a tap or Escape.
 * Reduced motion swaps the spring for a plain fade (toast.css).
 */
export function ToastProvider({ dismissLabel, children }: ToastProviderProps) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [leaving, setLeaving] = useState(false);
  const seq = useRef(0);
  const hold = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const exit = useRef<number | undefined>(undefined);
  const current = useRef<Shown | null>(null);
  current.current = shown;

  const clear = (): void => { window.clearTimeout(timer.current); window.clearTimeout(exit.current); };
  const dismiss = useCallback((): void => {
    window.clearTimeout(timer.current);
    if (current.current === null) return;
    setLeaving(true);
    exit.current = window.setTimeout(() => { setShown(null); setLeaving(false); }, EXIT_MS);
  }, []);
  const arm = useCallback((ms: number): void => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { if (hold.current) arm(1000); else dismiss(); }, ms);
  }, [dismiss]);

  const show = useCallback((text: string, tone: ToastTone = "success"): void => {
    window.clearTimeout(exit.current);
    seq.current += 1;
    setLeaving(false);
    setShown({ id: seq.current, text, tone });
    arm(toastMs(text));
  }, [arm]);

  useEffect(() => clear, []);
  useEffect(() => {
    if (shown === null) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") dismiss(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [shown, dismiss]);

  const api = useMemo<ToastApi>(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="om-toast-region" role="status" aria-live="polite" aria-atomic="true">
        {shown === null ? null : (
          <div
            className="om-toast" key={shown.id} data-tone={shown.tone} data-leaving={leaving ? "" : undefined}
            onMouseEnter={() => { hold.current = true; }} onMouseLeave={() => { hold.current = false; }}
            onFocus={() => { hold.current = true; }} onBlur={() => { hold.current = false; }}
          >
            <span className="om-toast__icon" aria-hidden="true"><Icon name={shown.tone === "success" ? "check" : "info"} size={18} /></span>
            <span className="om-toast__text">{shown.text}</span>
            <IconButton className="om-toast__close" label={dismissLabel} icon={<Icon name="close" size={16} />} onClick={dismiss} />
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
