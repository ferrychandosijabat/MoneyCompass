export type FeedbackKind = "success" | "error" | "info";

export interface FeedbackToastEvent {
  kind: FeedbackKind;
  message: string;
}

export interface ConfirmRequestOptions {
  title?: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmRequestDetail extends ConfirmRequestOptions {
  resolve: (confirmed: boolean) => void;
}

const TOAST_EVENT = "mc-feedback-toast";
const LOADING_EVENT = "mc-feedback-loading";
const CONFIRM_EVENT = "mc-feedback-confirm";

let activeLoadingCount = 0;
let activeLoadingLabel = "Menyimpan data...";

export function notifyFeedback(kind: FeedbackKind, message: string): void {
  if (typeof window === "undefined" || !message) return;
  window.dispatchEvent(
    new CustomEvent<FeedbackToastEvent>(TOAST_EVENT, {
      detail: { kind, message },
    })
  );
}

export function beginGlobalLoading(label = "Menyimpan data..."): () => void {
  if (typeof window === "undefined") return () => {};
  activeLoadingCount += 1;
  activeLoadingLabel = label;
  window.dispatchEvent(
    new CustomEvent(LOADING_EVENT, {
      detail: { count: activeLoadingCount, label: activeLoadingLabel },
    })
  );
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    activeLoadingCount = Math.max(0, activeLoadingCount - 1);
    window.dispatchEvent(
      new CustomEvent(LOADING_EVENT, {
        detail: { count: activeLoadingCount, label: activeLoadingLabel },
      })
    );
  };
}

export function subscribeFeedbackToast(
  handler: (ev: FeedbackToastEvent) => void
): () => void {
  const onEvent = (e: Event) => {
    const ce = e as CustomEvent<FeedbackToastEvent>;
    if (ce.detail) handler(ce.detail);
  };
  window.addEventListener(TOAST_EVENT, onEvent);
  return () => window.removeEventListener(TOAST_EVENT, onEvent);
}

export function subscribeGlobalLoading(
  handler: (state: { active: boolean; label: string }) => void
): () => void {
  const onEvent = (e: Event) => {
    const ce = e as CustomEvent<{ count: number; label: string }>;
    handler({
      active: (ce.detail?.count || 0) > 0,
      label: ce.detail?.label || "Menyimpan data...",
    });
  };
  window.addEventListener(LOADING_EVENT, onEvent);
  return () => window.removeEventListener(LOADING_EVENT, onEvent);
}

export function requestConfirm(options: ConfirmRequestOptions): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(true);
  return new Promise((resolve) => {
    window.dispatchEvent(
      new CustomEvent<ConfirmRequestDetail>(CONFIRM_EVENT, {
        detail: { ...options, resolve },
      })
    );
  });
}

export function subscribeConfirmRequest(
  handler: (req: ConfirmRequestDetail) => void
): () => void {
  const onEvent = (e: Event) => {
    const ce = e as CustomEvent<ConfirmRequestDetail>;
    if (ce.detail) handler(ce.detail);
  };
  window.addEventListener(CONFIRM_EVENT, onEvent);
  return () => window.removeEventListener(CONFIRM_EVENT, onEvent);
}
