import tesseractWorkerUrl from "tesseract.js/dist/worker.min.js?url";
import tesseractCoreUrl from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import { apiFetch, ApiError, StagingRow } from "./api";
import { beginGlobalLoading } from "./feedback";

export interface ReceiptOcrResult {
  items: StagingRow[];
  telemetry: {
    filename: string;
    engine: string;
    elapsed_ms: number;
  };
}

export function formatOcrError(
  err: unknown,
  fallback = "Gagal memproses foto struk."
): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  return fallback;
}

async function loadImageSource(
  file: File
): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Gagal memuat file gambar struk."));
      el.src = objUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(objUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objUrl);
    throw err;
  }
}

async function preprocessImageForBrowserOcr(file: File): Promise<Blob> {
  const src = await loadImageSource(file);
  try {
    const minWidth = 900;
    const maxDim = 2400;
    let scale = src.width < minWidth ? Math.min(2.5, 1000 / Math.max(src.width, 1)) : 1;
    const scaledMax = Math.max(src.width, src.height) * scale;
    if (scaledMax > maxDim) {
      scale = maxDim / Math.max(src.width, src.height, 1);
    }
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D tidak tersedia untuk memproses gambar.");
    }

    // White background so transparent PNGs never render black
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, w, h);
    src.draw(ctx, w, h);

    // Gentle grayscale contrast enhancement so medium-gray receipt text stays legible
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const contrast = 1.08;
    for (let i = 0; i < d.length; i += 4) {
      const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const boosted = Math.max(0, Math.min(255, (gray - 128) * contrast + 128));
      d[i] = boosted;
      d[i + 1] = boosted;
      d[i + 2] = boosted;
    }
    ctx.putImageData(imgData, 0, 0);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Gagal mengonversi gambar struk untuk OCR."));
        },
        "image/png"
      );
    });
  } finally {
    src.cleanup();
  }
}

async function createSafeTesseractWorker(
  langPath: string,
  workerPath: string,
  corePath: string
) {
  const { createWorker } = await import("tesseract.js");
  let rejectWorkerError: ((err: Error) => void) | null = null;
  let workerRef: Awaited<ReturnType<typeof createWorker>> | null = null;

  const errorPromise = new Promise<never>((_, reject) => {
    rejectWorkerError = reject;
  });

  const workerPromise = createWorker("eng", undefined, {
    workerPath,
    corePath,
    langPath,
    workerBlobURL: false,
    errorHandler: (e: unknown) => {
      if (rejectWorkerError) {
        rejectWorkerError(new Error(formatOcrError(e, "Gagal memuat mesin OCR browser.")));
      }
    },
  });

  try {
    workerRef = await Promise.race([workerPromise, errorPromise]);
    return workerRef;
  } catch (err) {
    if (workerRef) {
      await workerRef.terminate().catch(() => {});
    }
    throw err instanceof Error ? err : new Error(formatOcrError(err));
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Proses dibatalkan", "AbortError");
  }
}

async function runBrowserTesseractOcr(
  file: File,
  signal?: AbortSignal
): Promise<{ text: string; elapsedMs: number }> {
  throwIfAborted(signal);
  const t0 = performance.now();
  const blob = await preprocessImageForBrowserOcr(file);
  throwIfAborted(signal);

  const workerPath = new URL(tesseractWorkerUrl, window.location.origin).href;
  const corePath = new URL(tesseractCoreUrl, window.location.origin).href;
  const localLangPath = new URL("/assets/tessdata", window.location.origin).href;

  let worker: Awaited<ReturnType<typeof createSafeTesseractWorker>> | undefined;
  try {
    worker = await createSafeTesseractWorker(localLangPath, workerPath, corePath);
  } catch {
    throwIfAborted(signal);
    worker = await createSafeTesseractWorker(
      "https://tessdata.projectnaptha.com/4.0.0",
      workerPath,
      corePath
    );
  }

  let onAbort: (() => void) | null = null;
  try {
    throwIfAborted(signal);
    const activeWorker = worker;
    const abortPromise = signal
      ? new Promise<never>((_, reject) => {
          onAbort = () => {
            activeWorker.terminate().catch(() => {});
            reject(new DOMException("Proses dibatalkan", "AbortError"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        })
      : null;

    const result = abortPromise
      ? await Promise.race([activeWorker.recognize(blob), abortPromise])
      : await activeWorker.recognize(blob);
    throwIfAborted(signal);
    const text = (result.data.text || "").trim();
    if (!text) {
      throw new Error(
        "Teks struk tidak terbaca dari gambar. Pastikan gambar struk jelas."
      );
    }
    const elapsedMs = Math.round(performance.now() - t0);
    return { text, elapsedMs };
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException("Proses dibatalkan", "AbortError");
    }
    throw err instanceof Error ? err : new Error(formatOcrError(err));
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
    await worker?.terminate().catch(() => {});
  }
}

export interface ReceiptAttachmentDraft {
  dataUrl: string;
  filename: string;
  mimeType: string;
}

export async function compressReceiptForAttachment(
  file: File
): Promise<ReceiptAttachmentDraft> {
  const src = await loadImageSource(file);
  try {
    const maxWidth = 1000;
    const maxHeight = 1400;
    const scale = Math.min(
      1,
      maxWidth / Math.max(src.width, 1),
      maxHeight / Math.max(src.height, 1)
    );
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D tidak tersedia untuk mengompresi gambar.");
    }

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, w, h);
    src.draw(ctx, w, h);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    return {
      dataUrl,
      filename: file.name || "receipt.jpg",
      mimeType: "image/jpeg",
    };
  } finally {
    src.cleanup();
  }
}

export async function processReceiptImageFile(
  file: File,
  defaultWallet: string,
  saveArchive = false,
  options?: { signal?: AbortSignal; silentLoading?: boolean }
): Promise<ReceiptOcrResult> {
  throwIfAborted(options?.signal);
  const fd = new FormData();
  fd.append("file", file);
  fd.append("default_wallet", defaultWallet);
  fd.append("save_archive", String(saveArchive));

  try {
    return await apiFetch<ReceiptOcrResult>("/api/ingest/ocr", {
      method: "POST",
      body: fd,
      signal: options?.signal,
      skipGlobalLoading: options?.silentLoading,
    });
  } catch (err) {
    if (
      options?.signal?.aborted ||
      (err instanceof DOMException && err.name === "AbortError")
    ) {
      throw new DOMException("Proses dibatalkan", "AbortError");
    }
    const msg = formatOcrError(err, "");
    const serverOcrUnavailable =
      err instanceof ApiError &&
      (msg.includes("OpenCV") ||
        msg.includes("Tesseract") ||
        msg.includes("cv2") ||
        err.status === 501);

    if (!serverOcrUnavailable) {
      throw err instanceof Error ? err : new Error(formatOcrError(err));
    }

    const stop = options?.silentLoading
      ? () => {}
      : beginGlobalLoading("Membaca teks struk di browser...");
    try {
      const { text, elapsedMs } = await runBrowserTesseractOcr(file, options?.signal);
      return await apiFetch<ReceiptOcrResult>("/api/ingest/ocr-text", {
        method: "POST",
        signal: options?.signal,
        skipGlobalLoading: options?.silentLoading,
        body: JSON.stringify({
          raw_text: text,
          filename: file.name || "mobile_receipt.jpg",
          default_wallet: defaultWallet,
          elapsed_ms: elapsedMs,
        }),
      });
    } catch (innerErr) {
      if (
        options?.signal?.aborted ||
        (innerErr instanceof DOMException && innerErr.name === "AbortError")
      ) {
        throw new DOMException("Proses dibatalkan", "AbortError");
      }
      throw innerErr instanceof Error
        ? innerErr
        : new Error(formatOcrError(innerErr));
    } finally {
      stop();
    }
  }
}
