import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  ConfirmRequestOptions,
  FeedbackKind,
  subscribeConfirmRequest,
  subscribeFeedbackToast,
  subscribeGlobalLoading,
} from "../lib/feedback";
import { useTheme } from "../lib/theme";

export const FeedbackHost: React.FC = () => {
  const { isDark } = useTheme();
  const [loading, setLoading] = useState<{ active: boolean; label: string }>({
    active: false,
    label: "Menyimpan data...",
  });
  const [toast, setToast] = useState<{
    id: number;
    kind: FeedbackKind;
    message: string;
  } | null>(null);
  const [confirmReq, setConfirmReq] = useState<
    (ConfirmRequestOptions & { resolve: (ok: boolean) => void }) | null
  >(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const unsubLoad = subscribeGlobalLoading((state) => {
      setLoading(state);
    });
    const unsubConfirm = subscribeConfirmRequest((req) => {
      setConfirmReq(req);
    });
    const unsubToast = subscribeFeedbackToast(({ kind, message }) => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
      }
      const id = Date.now();
      setToast({ id, kind, message });
      timerRef.current = window.setTimeout(
        () => {
          setToast((prev) => (prev?.id === id ? null : prev));
        },
        kind === "error" ? 5000 : 3500
      );
    });
    return () => {
      unsubLoad();
      unsubConfirm();
      unsubToast();
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const toastStyle: React.CSSProperties | undefined = toast
    ? toast.kind === "success"
      ? {
          backgroundColor: isDark ? "#064E3B" : "#ECFDF5",
          borderColor: isDark ? "#10B981" : "#6EE7B7",
          color: isDark ? "#ECFDF5" : "#064E3B",
        }
      : toast.kind === "error"
      ? {
          backgroundColor: isDark ? "#7F1D1D" : "#FEF2F2",
          borderColor: isDark ? "#EF4444" : "#FCA5A5",
          color: isDark ? "#FEF2F2" : "#7F1D1D",
        }
      : {
          backgroundColor: isDark ? "#1E293B" : "#F0FDFA",
          borderColor: isDark ? "#475569" : "#5EEAD4",
          color: isDark ? "#F8FAFC" : "#134E4A",
        }
    : undefined;

  const loadingStyle: React.CSSProperties = {
    backgroundColor: isDark ? "#0F172A" : "#FFFFFF",
    borderColor: isDark ? "#334155" : "#CBD5E1",
    color: isDark ? "#F8FAFC" : "#0F172A",
  };

  return (
    <>
      {loading.active && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed left-1/2 top-16 z-[80] -translate-x-1/2"
        >
          <div
            style={loadingStyle}
            className="inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-bold shadow-xl"
          >
            <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
            <span>{loading.label}</span>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed left-1/2 top-16 z-[85] w-[calc(100%-2rem)] max-w-md -translate-x-1/2"
        >
          <div
            style={toastStyle}
            className="flex items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold shadow-2xl"
          >
            <div className="flex min-w-0 items-center gap-2">
              {toast.kind === "success" ? (
                <CheckCircle2
                  className="h-4 w-4 shrink-0"
                  style={{ color: isDark ? "#34D399" : "#059669" }}
                />
              ) : toast.kind === "error" ? (
                <AlertCircle
                  className="h-4 w-4 shrink-0"
                  style={{ color: isDark ? "#F87171" : "#DC2626" }}
                />
              ) : (
                <Info
                  className="h-4 w-4 shrink-0"
                  style={{ color: isDark ? "#38BDF8" : "#0F766E" }}
                />
              )}
              <span className="break-words">{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Tutup notifikasi"
              className="shrink-0 rounded p-0.5 opacity-80 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {confirmReq && (
        <ConfirmDialog
          open
          title={confirmReq.title || "Konfirmasi"}
          description={confirmReq.description}
          confirmLabel={confirmReq.confirmLabel || "Ya, Lanjutkan"}
          cancelLabel={confirmReq.cancelLabel || "Batal"}
          danger={confirmReq.danger ?? true}
          onConfirm={() => {
            const res = confirmReq.resolve;
            setConfirmReq(null);
            res(true);
          }}
          onCancel={() => {
            const res = confirmReq.resolve;
            setConfirmReq(null);
            res(false);
          }}
        />
      )}
    </>
  );
};
