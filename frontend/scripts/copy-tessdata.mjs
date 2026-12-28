import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

const src = resolve(
  rootDir,
  "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"
);
const destDir = resolve(rootDir, "public/assets/tessdata");
const dest = resolve(destDir, "eng.traineddata.gz");

if (!existsSync(src)) {
  console.warn(
    `[copy-tessdata] Warning: ${src} not found. Browser OCR will fall back to CDN.`
  );
  process.exit(0);
}

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);
console.log(`[copy-tessdata] Copied eng.traineddata.gz -> ${dest}`);
