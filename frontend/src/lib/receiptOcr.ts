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

async function preprocessImageForBrowserOcr(file: File): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  const minWidth = 1200;
  const scale = bitmap.width < minWidth ? Math.min(2.5, minWidth / bitmap.width) : 1;
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Canvas 2D tidak tersedia untuk memproses gambar.");
  }

  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  // Convert to high-contrast grayscale to improve receipt recognition
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const boosted = Math.max(0, Math.min(255, (gray - 128) * 1.25 + 128));
    d[i] = boosted;
    d[i + 1] = boosted;
    d[i + 2] = boosted;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

async function runBrowserTesseractOcr(file: File): Promise<{ text: string; elapsedMs: number }> {
  const t0 = performance.now();
  const canvas = await preprocessImageForBrowserOcr(file);
  const { createWorker } = await import("tesseract.js");

  let worker;
  try {
    worker = await createWorker("ind+eng");
  } catch {
    worker = await createWorker("eng");
  }

  try {
    const result = await worker.recognize(canvas);
    const elapsedMs = Math.round(performance.now() - t0);
    return { text: result.data.text || "", elapsedMs };
  } finally {
    await worker.terminate();
  }
}

export async function processReceiptImageFile(
  file: File,
  defaultWallet: string,
  saveArchive = false
): Promise<ReceiptOcrResult> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("default_wallet", defaultWallet);
  fd.append("save_archive", String(saveArchive));

  try {
    return await apiFetch<ReceiptOcrResult>("/api/ingest/ocr", {
      method: "POST",
      body: fd,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const serverOcrUnavailable =
      err instanceof ApiError &&
      (msg.includes("OpenCV") ||
        msg.includes("Tesseract") ||
        msg.includes("cv2") ||
        err.status === 501);

    if (!serverOcrUnavailable) {
      throw err;
    }

    const stop = beginGlobalLoading("Membaca teks struk di browser...");
    try {
      const { text, elapsedMs } = await runBrowserTesseractOcr(file);
      return await apiFetch<ReceiptOcrResult>("/api/ingest/ocr-text", {
        method: "POST",
        body: JSON.stringify({
          raw_text: text,
          filename: file.name || "mobile_receipt.jpg",
          default_wallet: defaultWallet,
          elapsed_ms: elapsedMs,
        }),
      });
    } finally {
      stop();
    }
  }
}
