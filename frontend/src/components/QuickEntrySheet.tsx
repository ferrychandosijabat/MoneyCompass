import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeftRight, Bookmark, Camera, CheckCircle2, ChevronRight, Image as ImageIcon, Loader2, Sparkles, X, Zap } from "lucide-react";
import { notifyFeedback } from "../lib/feedback";
import { formatNowDisplay, mergeCategoriesWithDetails } from "../lib/formatters";
import {
  compressReceiptForAttachment,
  formatOcrError,
  processReceiptImageFile,
  ReceiptAttachmentDraft,
} from "../lib/receiptOcr";
import {
  CategoryDetail,
  fetchCategories,
  fetchCategoryDetails,
  fetchPreferences,
  fetchTransactionTemplates,
  fetchWallets,
  formatIDR,
  postTransactionIdempotent,
  TransactionTemplate,
  WalletBalance,
} from "../lib/api";
import { BottomSheet } from "./BottomSheet";
import { CategoryPickerPage } from "./CategoryPickerPage";
import { CurrencyInput } from "./CurrencyInput";
import { ImageLightbox } from "./ImageLightbox";
import { MemoSuggestionChips } from "./MemoSuggestionChips";
import { TransferFeeField } from "./TransferFeeField";
import { CategoryIcon } from "./CategoryVisuals";
import { WalletPickerPage } from "./WalletPickerPage";
import { WalletIcon } from "./WalletVisuals";
import {
  getLastTransferTarget,
  getLastWallet,
  setLastTransferTarget,
  setLastWallet,
} from "../lib/useFormDraft";

const QUICK_AMOUNTS = [
  { label: "15rb", value: 15000 },
  { label: "25rb", value: 25000 },
  { label: "50rb", value: 50000 },
  { label: "100rb", value: 100000 },
] as const;

function levenshteinSimilarity(a: string, b: string): number {
  const s1 = a.toLowerCase();
  const s2 = b.toLowerCase();
  if (s1 === s2) return 1;
  const n = s1.length;
  const m = s2.length;
  if (!n || !m) return 0;
  const dp: number[] = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= m; j++) {
      const tmp = dp[j];
      dp[j] =
        s1[i - 1] === s2[j - 1]
          ? prev
          : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return 1 - dp[m] / Math.max(n, m);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchAndStripLabel(
  working: string,
  candidates: { label: string; scoreBoost?: number }[]
): { matchedLabel: string | null; remaining: string } {
  const sorted = [...candidates].sort((a, b) => b.label.length - a.label.length);

  // 1. Exact phrase/word match (case-insensitive, position-independent)
  for (const cand of sorted) {
    const esc = escapeRegExp(cand.label.trim());
    if (!esc) continue;
    const rx = new RegExp(`(?:^|\\s)${esc}(?=$|\\s)`, "i");
    if (rx.test(working)) {
      return {
        matchedLabel: cand.label,
        remaining: working.replace(rx, " ").replace(/\s+/g, " ").trim(),
      };
    }
  }

  // 2. Token-by-token check: exact word inside candidate OR fuzzy similarity >= 0.8
  const tokens = working.split(/\s+/).filter(Boolean);
  let bestIdx = -1;
  let bestLabel: string | null = null;
  let bestScore = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i].toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, "");
    if (tok.length < 3) continue;
    for (const cand of sorted) {
      const candWords = cand.label
        .toLowerCase()
        .split(/[\s/&_-]+/)
        .filter((w) => w.length >= 2);
      const exactWordHit = candWords.some((w) => w === tok);
      const containsHit =
        tok.length >= 4 &&
        candWords.some((w) => w.includes(tok) || (w.length >= 4 && tok.includes(w)));
      const sim = Math.max(
        levenshteinSimilarity(tok, cand.label),
        ...candWords.map((w) => levenshteinSimilarity(tok, w))
      );
      const score = exactWordHit ? 1.0 : containsHit ? 0.9 : sim;
      if (score >= 0.8 && score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestLabel = cand.label;
      }
    }
  }

  if (bestLabel !== null && bestIdx >= 0) {
    const nextTokens = tokens.filter((_, idx) => idx !== bestIdx);
    return {
      matchedLabel: bestLabel,
      remaining: nextTokens.join(" ").trim(),
    };
  }

  return { matchedLabel: null, remaining: working };
}

export function parseQuickText(
  raw: string,
  wallets: string[],
  categories: CategoryDetail[] = []
): {
  memo: string;
  amount: number | null;
  wallet: string | null;
  category: string | null;
  subcategory: string | null;
  txType: "Expense" | "Income" | null;
} {
  const text = (raw || "").trim();
  if (!text) {
    return {
      memo: "",
      amount: null,
      wallet: null,
      category: null,
      subcategory: null,
      txType: null,
    };
  }

  let working = text;
  let amount: number | null = null;
  let wallet: string | null = null;
  let category: string | null = null;
  let subcategory: string | null = null;
  let txType: "Expense" | "Income" | null = null;

  // 1. Match patterns like "24rb", "25 ribu", "24.5rb", "24k", "1.5jt", "25000", "58.000"
  // Scan ALL numeric matches so small quantities like "(2)" in "Milk Tea (2) BCA 58000"
  // never block the real amount later in the text.
  const amtCandidates = Array.from(
    working.matchAll(/(?<![\w])(\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)\s*(jt|juta|rb|ribu|k)?\b/gi)
  ).map((m) => {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const rawNum = m[1];
    const unit = (m[2] || "").toLowerCase();
    const isGroupedThousands = /^\d{1,3}(?:\.\d{3})+$/.test(rawNum) && !unit;
    const num = isGroupedThousands
      ? parseFloat(rawNum.replace(/\./g, ""))
      : parseFloat(rawNum.replace(",", "."));
    let parsedAmt: number | null = null;
    if (unit === "jt" || unit === "juta") {
      parsedAmt = Math.round(num * 1_000_000);
    } else if (unit === "rb" || unit === "ribu" || unit === "k") {
      parsedAmt = Math.round(num * 1_000);
    } else if (num >= 100) {
      parsedAmt = Math.round(num);
    }
    const prevChar = start > 0 ? working[start - 1] : "";
    const nextChar = end < working.length ? working[end] : "";
    const inParens = prevChar === "(" && nextChar === ")";
    return { start, end, parsedAmt, hasUnit: Boolean(unit), inParens };
  });

  const validCandidates = amtCandidates.filter((c) => c.parsedAmt !== null);
  const chosenAmt =
    validCandidates.find((c) => !c.inParens && c.hasUnit) ||
    validCandidates.find((c) => !c.inParens) ||
    validCandidates.find((c) => c.hasUnit) ||
    null;

  if (chosenAmt && chosenAmt.parsedAmt !== null) {
    amount = chosenAmt.parsedAmt;
    working = `${working.slice(0, chosenAmt.start)} ${working.slice(chosenAmt.end)}`
      .replace(/\s+/g, " ")
      .trim();
  }

  // 2. Match known wallet anywhere in the sentence (exact or fuzzy token)
  const walletRes = matchAndStripLabel(
    working,
    wallets.map((w) => ({ label: w }))
  );
  if (walletRes.matchedLabel) {
    wallet = walletRes.matchedLabel;
    working = walletRes.remaining;
  }

  // 3. Match subcategory first, then category anywhere in remaining words
  const subCandidates: { label: string; parent: CategoryDetail }[] = [];
  for (const c of categories) {
    if (c.name === "Transfer") continue;
    for (const s of c.subcategories || []) {
      subCandidates.push({ label: s.name, parent: c });
    }
  }
  if (subCandidates.length > 0 && working) {
    const subRes = matchAndStripLabel(
      working,
      subCandidates.map((sc) => ({ label: sc.label }))
    );
    if (subRes.matchedLabel) {
      const hit = subCandidates.find((sc) => sc.label === subRes.matchedLabel);
      if (hit) {
        category = hit.parent.name;
        subcategory = hit.label;
        txType = hit.parent.type === "INCOME" ? "Income" : "Expense";
        working = subRes.remaining;
      }
    }
  }

  if (!category && categories.length > 0 && working) {
    const catCandidates = categories.filter((c) => c.name !== "Transfer");
    const catRes = matchAndStripLabel(
      working,
      catCandidates.map((c) => ({ label: c.name }))
    );
    if (catRes.matchedLabel) {
      const hit = catCandidates.find((c) => c.name === catRes.matchedLabel);
      if (hit) {
        category = hit.name;
        subcategory = "";
        txType = hit.type === "INCOME" ? "Income" : "Expense";
        working = catRes.remaining;
      }
    }
  }

  const memo = working
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return { memo, amount, wallet, category, subcategory, txType };
}

interface QuickEntrySheetProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (msg: string) => void;
  onOpenCamera?: () => void;
  onOpenGallery?: () => void;
  defaultDate?: string;
  accountId?: number | null;
}

export const QuickEntrySheet: React.FC<QuickEntrySheetProps> = ({
  open,
  onClose,
  onSuccess,
  defaultDate,
  accountId,
}) => {
  const camInputRef = useRef<HTMLInputElement | null>(null);
  const galInputRef = useRef<HTMLInputElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const requestEpochRef = useRef(0);
  const [walletItems, setWalletItems] = useState<WalletBalance[]>([]);
  const [catDetails, setCatDetails] = useState<CategoryDetail[]>([]);
  const [categories, setCategories] = useState<string[]>(["Makan", "Transportasi", "Belanja", "Others"]);
  const [pickerView, setPickerView] = useState<null | "wallet-src" | "wallet-dst" | "category">(null);
  const [txType, setTxType] = useState<"Expense" | "Income" | "Transfer">("Expense");
  const [naturalText, setNaturalText] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [category, setCategory] = useState("");
  const [subcategory, setSubcategory] = useState("");
  const [srcWallet, setSrcWallet] = useState(() => getLastWallet("BCA"));
  const [dstWallet, setDstWallet] = useState(() => getLastTransferTarget("SeaBank"));
  const [feeAmount, setFeeAmount] = useState("");
  const [memoFocused, setMemoFocused] = useState(false);
  const [zeroMode, setZeroMode] = useState<"none" | "000">("none");
  const [busy, setBusy] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);
  const [ocrDupWarning, setOcrDupWarning] = useState<string | null>(null);
  const [ocrDateDisplay, setOcrDateDisplay] = useState<string>("");
  const [receiptAttachment, setReceiptAttachment] = useState<ReceiptAttachmentDraft | null>(null);
  const [previewLightboxOpen, setPreviewLightboxOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [templates, setTemplates] = useState<TransactionTemplate[]>([]);

  const wallets = walletItems.length > 0 ? walletItems.map((w) => w.name) : ["BCA", "SeaBank", "GoPay", "Cash"];

  const resetAllFormFields = () => {
    setErr(null);
    setPickerView(null);
    setTxType("Expense");
    setNaturalText("");
    setAmount("");
    setMemo("");
    setCategory("");
    setSubcategory("");
    setFeeAmount("");
    setMemoFocused(false);
    setOcrBusy(false);
    setOcrNotice(null);
    setOcrDupWarning(null);
    setOcrDateDisplay("");
    setReceiptAttachment(null);
    setPreviewLightboxOpen(false);
    if (camInputRef.current) camInputRef.current.value = "";
    if (galInputRef.current) galInputRef.current.value = "";
  };

  useEffect(() => {
    if (!open) return;
    resetAllFormFields();
    fetchWallets(true, false, accountId)
      .then((ws) => {
        if (ws.length > 0) setWalletItems(ws);
      })
      .catch(() => {});
    fetchTransactionTemplates()
      .then((items) => setTemplates(items))
      .catch(() => setTemplates([]));
    fetchCategoryDetails("Semua")
      .then((cds) => setCatDetails(cds.details || []))
      .catch(() => {});
    fetchCategories(false)
      .then((cs) => {
        if (cs.length > 0) setCategories(cs);
      })
      .catch(() => {});
    fetchPreferences()
      .then((p) => setZeroMode(p.keyboard_zero_mode || "none"))
      .catch(() => {});
  }, [open, accountId]);

  const applyQuickTemplate = (tpl: TransactionTemplate) => {
    setTxType(tpl.type);
    setAmount(tpl.amount > 0 ? String(tpl.amount) : "");
    setCategory(tpl.type === "Transfer" ? "" : tpl.category || "");
    setSubcategory(tpl.type === "Transfer" ? "" : tpl.subcategory || "");
    setMemo(tpl.memo || "");
    if (tpl.type === "Transfer" && tpl.wallet_raw && tpl.wallet_raw.includes("->")) {
      const [fromW, toW] = tpl.wallet_raw.split("->").map((s) => s.trim());
      if (fromW) setSrcWallet(fromW);
      if (toW) setDstWallet(toW);
    } else if (tpl.wallet_raw) {
      const matched = wallets.find((w) => w.toLowerCase() === tpl.wallet_raw.toLowerCase());
      setSrcWallet(matched || tpl.wallet_raw);
    }
    notifyFeedback("success", `Template "${tpl.name}" diterapkan.`);
  };

  if (!open) return null;

  const mergedCategories = mergeCategoriesWithDetails(catDetails, categories);

  const srcWalletObj = walletItems.find((w) => w.name === srcWallet);
  const dstWalletObj = walletItems.find((w) => w.name === dstWallet);
  const selectedCatObj = mergedCategories.find((c) => c.name === category);

  const handleApplyNatural = () => {
    const parsed = parseQuickText(naturalText, wallets, mergedCategories);
    if (parsed.amount !== null) setAmount(String(parsed.amount));
    if (parsed.memo) setMemo(parsed.memo);
    if (parsed.wallet) {
      setSrcWallet(parsed.wallet);
      setLastWallet(parsed.wallet);
    }
    if (parsed.category) {
      setCategory(parsed.category);
      setSubcategory(parsed.subcategory || "");
    }
    if (parsed.txType && txType !== "Transfer") {
      setTxType(parsed.txType);
    }
  };

  const handleRequestClose = () => {
    if (busy || ocrBusy) {
      requestEpochRef.current += 1;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      notifyFeedback("info", "Proses dibatalkan");
    }
    resetAllFormFields();
    setBusy(false);
    onClose();
  };

  const handleReceiptFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    const epoch = ++requestEpochRef.current;
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setOcrBusy(true);
    setErr(null);
    setOcrDupWarning(null);
    setOcrNotice("Membaca struk...");
    try {
      const [res, attachment] = await Promise.all([
        processReceiptImageFile(file, srcWallet || getLastWallet("BCA"), false, {
          signal: controller.signal,
          silentLoading: true,
        }),
        compressReceiptForAttachment(file).catch(() => null),
      ]);
      if (controller.signal.aborted || epoch !== requestEpochRef.current) return;
      const item = res.items[0];
      if (!item) {
        throw new Error("Tidak ada data transaksi yang berhasil diekstrak dari struk.");
      }

      if (attachment) {
        setReceiptAttachment(attachment);
      }

      setTxType(item.type);
      const absAmt = Math.abs(Number(item.amount) || 0);
      if (absAmt > 0) {
        setAmount(String(absAmt));
      }

      if (item.type === "Transfer" && item.wallet_raw && item.wallet_raw.includes("->")) {
        const [fromW, toW] = item.wallet_raw.split("->").map((s) => s.trim());
        if (fromW) setSrcWallet(fromW);
        if (toW) setDstWallet(toW);
      } else if (item.wallet_raw) {
        const matched = wallets.find(
          (w) => w.toLowerCase() === item.wallet_raw.toLowerCase()
        );
        setSrcWallet(matched || item.wallet_raw);
      }

      setCategory(item.type === "Transfer" ? "" : item.category || "");
      setSubcategory("");
      setMemo(item.memo || "");
      setOcrDateDisplay(item.date_display || "");
      setOcrNotice(
        "Data struk berhasil diisi ke form. Periksa kembali lalu tekan Simpan Cepat."
      );
      if (
        item.dup_status === "POTENTIAL_DUPLICATE" ||
        item.dup_status === "POSSIBLE_DUPLICATE"
      ) {
        setOcrDupWarning(
          item.dup_detail || "Terdeteksi mirip transaksi yang sudah ada."
        );
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        epoch !== requestEpochRef.current ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      const msg = formatOcrError(error);
      setErr(msg);
      setOcrNotice(null);
    } finally {
      if (epoch === requestEpochRef.current) {
        setOcrBusy(false);
        activeAbortRef.current = null;
      }
      if (camInputRef.current) camInputRef.current.value = "";
      if (galInputRef.current) galInputRef.current.value = "";
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) {
      setErr("Nominal harus lebih dari 0.");
      return;
    }
    if (txType === "Transfer" && srcWallet === dstWallet) {
      setErr("Dompet sumber dan tujuan tidak boleh sama.");
      return;
    }

    const epoch = ++requestEpochRef.current;
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setBusy(true);
    try {
      const walletRaw = txType === "Transfer" ? `${srcWallet} -> ${dstWallet}` : srcWallet;
      const feeVal = txType === "Transfer" ? Math.max(0, parseFloat(feeAmount) || 0) : 0;
      const res = await postTransactionIdempotent(
        {
          timestamp: ocrDateDisplay || defaultDate || formatNowDisplay(),
          type: txType,
          category: txType === "Transfer" ? "Transfer" : category,
          subcategory: txType === "Transfer" ? "" : subcategory,
          amount: amt,
          currency: "IDR",
          memo: memo.trim(),
          wallet_raw: walletRaw,
          fee_amount: feeVal,
          ...(receiptAttachment
            ? {
                receipt_data_url: receiptAttachment.dataUrl,
                receipt_filename: receiptAttachment.filename,
                receipt_mime_type: receiptAttachment.mimeType,
              }
            : {}),
        },
        `${txType}: ${memo.trim() || formatIDR(amt)}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted || epoch !== requestEpochRef.current) return;
      setLastWallet(srcWallet);
      if (txType === "Transfer") setLastTransferTarget(dstWallet);
      resetAllFormFields();
      const doneMsg = res.queued
        ? "Offline: transaksi masuk Offline Queue & akan sync otomatis."
        : `Tersimpan! ${txType} ${formatIDR(amt)} (${walletRaw})`;
      notifyFeedback(res.queued ? "info" : "success", doneMsg);
      onSuccess(doneMsg);
      onClose();
    } catch (error) {
      if (
        controller.signal.aborted ||
        epoch !== requestEpochRef.current ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      const msg = error instanceof Error ? error.message : "Gagal menyimpan.";
      setErr(msg);
      notifyFeedback("error", msg);
    } finally {
      if (epoch === requestEpochRef.current) {
        setBusy(false);
        activeAbortRef.current = null;
      }
    }
  };

  if (pickerView === "wallet-src" || pickerView === "wallet-dst") {
    const selectedName = pickerView === "wallet-src" ? srcWallet : dstWallet;
    return (
      <BottomSheet
        open
        onClose={handleRequestClose}
        className="max-h-[85dvh] bg-slate-50"
      >
        <div className="px-3 pb-6 pt-1">
          <WalletPickerPage
            title={pickerView === "wallet-dst" ? "Pilih Dompet Tujuan" : "Pilih Dompet"}
            wallets={walletItems}
            selectedWallet={selectedName}
            onSelect={(name) => {
              if (pickerView === "wallet-src") {
                setSrcWallet(name);
                setLastWallet(name);
              } else {
                setDstWallet(name);
                setLastTransferTarget(name);
              }
              setPickerView(null);
            }}
            onBack={() => setPickerView(null)}
          />
        </div>
      </BottomSheet>
    );
  }

  if (pickerView === "category") {
    return (
      <BottomSheet
        open
        onClose={handleRequestClose}
        className="max-h-[85dvh] bg-slate-50"
      >
        <div className="px-3 pb-6 pt-1">
          <CategoryPickerPage
            title="Pilih Kategori"
            categories={mergedCategories}
            selectedCategory={category}
            selectedSubcategory={subcategory}
            initialTab={txType === "Income" ? "INCOME" : "EXPENSE"}
            allowSubcategories
            onSelect={(catName, subName) => {
              setCategory(catName);
              setSubcategory(subName);
              setPickerView(null);
            }}
            onBack={() => setPickerView(null)}
          />
        </div>
      </BottomSheet>
    );
  }

  return (
    <>
      <BottomSheet open onClose={handleRequestClose}>
        <form onSubmit={handleSubmit} className="space-y-3 px-4 pb-6 pt-1">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-teal-800">
            <Zap className="h-5 w-5" />
            <h3 className="text-base font-bold text-slate-900">Quick-Entry 1 Tangan</h3>
          </div>
          <button
            type="button"
            onClick={handleRequestClose}
            aria-label="Tutup"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Saved Transaction Template Chips */}
        {templates.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyQuickTemplate(tpl)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
              >
                <Bookmark className="h-3 w-3 shrink-0 text-amber-600" />
                <span className="max-w-[9rem] truncate">{tpl.name}</span>
                {tpl.amount > 0 && (
                  <span className="opacity-75">· {formatIDR(tpl.amount)}</span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* Natural Text Quick Parser */}
        <div className="flex gap-1.5">
          <input
            value={naturalText}
            onChange={(e) => setNaturalText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleApplyNatural();
              }
            }}
            placeholder='Cepat: "kopi 24rb gopay"'
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <button
            type="button"
            onClick={handleApplyNatural}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-700"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Parse
          </button>
        </div>

        {/* Type Chips */}
        <div className="grid grid-cols-3 gap-1.5">
          {(["Expense", "Income", "Transfer"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTxType(t)}
              className={`rounded-lg border py-1.5 text-xs font-bold transition ${
                txType === t
                  ? t === "Income"
                    ? "border-emerald-700 bg-emerald-700 text-white"
                    : t === "Transfer"
                    ? "border-sky-700 bg-sky-700 text-white"
                    : "border-red-700 bg-red-700 text-white"
                  : "border-slate-300 bg-slate-50 text-slate-700"
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        {/* Quick Amount Chips */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_AMOUNTS.map((qa) => (
              <button
                key={qa.label}
                type="button"
                onClick={() => setAmount(String(qa.value))}
                className={`rounded-full border px-3 py-1 text-xs font-bold ${
                  amount === String(qa.value)
                    ? "border-teal-700 bg-teal-700 text-white"
                    : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {qa.label}
              </button>
            ))}
          </div>
          <div className="flex gap-1.5">
            <CurrencyInput
              value={amount}
              onValueChange={setAmount}
              placeholder="Nominal (IDR)"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold"
              required
            />
            {zeroMode === "000" && (
              <button
                type="button"
                onClick={() => setAmount((prev) => `${prev || "1"}000`)}
                className="rounded-lg border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-extrabold text-teal-800 hover:bg-teal-100"
              >
                +000
              </button>
            )}
          </div>
        </div>

        {/* Wallets & Category */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-0.5 block text-[11px] font-semibold text-slate-600">
              {txType === "Transfer" ? "Dari Dompet" : "Dompet"}
            </label>
            <button
              type="button"
              onClick={() => setPickerView("wallet-src")}
              className="flex w-full items-center justify-between gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-left text-xs transition hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                  style={{ backgroundColor: srcWalletObj?.color || "#0F766E" }}
                >
                  <WalletIcon icon={srcWalletObj?.icon || "wallet"} className="h-3 w-3" />
                </span>
                <span className="truncate font-semibold text-slate-900">{srcWallet}</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>
          </div>
          {txType === "Transfer" ? (
            <div>
              <div className="mb-0.5 flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-600">Ke Dompet</label>
                <button
                  type="button"
                  onClick={() => {
                    const tmp = srcWallet;
                    setSrcWallet(dstWallet);
                    setDstWallet(tmp);
                  }}
                  className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-teal-700"
                >
                  <ArrowLeftRight className="h-3 w-3" /> Tukar
                </button>
              </div>
              <button
                type="button"
                onClick={() => setPickerView("wallet-dst")}
                className="flex w-full items-center justify-between gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-left text-xs transition hover:bg-slate-50"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                    style={{ backgroundColor: dstWalletObj?.color || "#0F766E" }}
                  >
                    <WalletIcon icon={dstWalletObj?.icon || "wallet"} className="h-3 w-3" />
                  </span>
                  <span className="truncate font-semibold text-slate-900">{dstWallet}</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            </div>
          ) : (
            <div>
              <label className="mb-0.5 block text-[11px] font-semibold text-slate-600">
                Kategori
              </label>
              <button
                type="button"
                onClick={() => setPickerView("category")}
                className="flex w-full items-center justify-between gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-left text-xs transition hover:bg-slate-50"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {category ? (
                    <>
                      <span
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                        style={{ backgroundColor: selectedCatObj?.color || "#0F766E" }}
                      >
                        <CategoryIcon icon={selectedCatObj?.icon || "tag"} className="h-3 w-3" />
                      </span>
                      <span className="truncate font-semibold text-slate-900">
                        {subcategory ? `${category} › ${subcategory}` : category}
                      </span>
                    </>
                  ) : (
                    <span className="truncate font-medium text-slate-500">Auto-Rule Memo</span>
                  )}
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            </div>
          )}
        </div>

        {/* Transfer Fee */}
        {txType === "Transfer" && (
          <TransferFeeField value={feeAmount} onChange={setFeeAmount} compact />
        )}

        <input
          ref={camInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(e) => handleReceiptFiles(e.target.files)}
          className="hidden"
        />
        <input
          ref={galInputRef}
          type="file"
          accept="image/*"
          onChange={(e) => handleReceiptFiles(e.target.files)}
          className="hidden"
        />

        <div className="flex gap-1.5">
          <input
            value={memo}
            maxLength={200}
            onChange={(e) => setMemo(e.target.value)}
            onFocus={() => setMemoFocused(true)}
            onBlur={() => setTimeout(() => setMemoFocused(false), 120)}
            placeholder="Memo singkat (opsional)"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <button
            type="button"
            title="Foto Struk"
            disabled={busy || ocrBusy}
            onClick={() => camInputRef.current?.click()}
            className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            {ocrBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
          </button>
        </div>

        <MemoSuggestionChips
          query={memo}
          active={memoFocused}
          txType={txType}
          accountId={accountId}
          onSelect={(s) => {
            setMemo(s.memo);
            if (txType !== "Transfer" && s.category) {
              setCategory(s.category);
              setSubcategory(s.subcategory || "");
            }
            if (s.source_wallet) {
              const matchSrc = wallets.find(
                (w) => w.toLowerCase() === s.source_wallet.toLowerCase()
              );
              if (matchSrc) {
                setSrcWallet(matchSrc);
                setLastWallet(matchSrc);
              }
            }
            if (txType === "Transfer" && s.target_wallet) {
              const matchDst = wallets.find(
                (w) => w.toLowerCase() === s.target_wallet.toLowerCase()
              );
              if (matchDst) {
                setDstWallet(matchDst);
                setLastTransferTarget(matchDst);
              }
            }
          }}
        />

        {receiptAttachment && (
          <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-2">
            <button
              type="button"
              onClick={() => setPreviewLightboxOpen(true)}
              title="Lihat foto struk"
              className="shrink-0 overflow-hidden rounded-md border border-slate-300 bg-white"
            >
              <img
                src={receiptAttachment.dataUrl}
                alt="Lampiran struk"
                className="h-12 w-12 object-cover"
              />
            </button>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-xs font-bold text-slate-900">
                {receiptAttachment.filename}
              </div>
              <div className="text-[10px] font-semibold text-teal-700">
                Dilampirkan sebagai dokumentasi memo
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReceiptAttachment(null)}
              aria-label="Hapus lampiran struk"
              className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-red-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {ocrDateDisplay && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700">
            <span className="truncate font-semibold">
              Tanggal struk: {ocrDateDisplay}
            </span>
            <button
              type="button"
              onClick={() => setOcrDateDisplay("")}
              aria-label="Reset tanggal struk"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {ocrBusy && ocrNotice && (
          <div className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-800">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>{ocrNotice}</span>
          </div>
        )}

        {!ocrBusy && ocrNotice && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{ocrNotice}</span>
          </div>
        )}

        {ocrDupWarning && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{ocrDupWarning}</span>
          </div>
        )}

        {err && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-800">
            {err}
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            title="Ambil Foto Struk (Kamera)"
            disabled={busy || ocrBusy}
            onClick={() => camInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-2.5 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-60"
          >
            <Camera className="h-4 w-4" />
            <span>Kamera</span>
          </button>
          <button
            type="button"
            title="Pilih Gambar Struk (Galeri)"
            disabled={busy || ocrBusy}
            onClick={() => galInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <ImageIcon className="h-4 w-4" />
            <span>Galeri</span>
          </button>
          <button
            type="submit"
            disabled={busy || ocrBusy}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-teal-700 py-2.5 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-60"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{busy ? "Menyimpan..." : "Simpan Cepat"}</span>
          </button>
        </div>
        </form>
      </BottomSheet>

      <ImageLightbox
        src={previewLightboxOpen && receiptAttachment ? receiptAttachment.dataUrl : null}
        alt={receiptAttachment?.filename || "Foto struk"}
        onClose={() => setPreviewLightboxOpen(false)}
      />
    </>
  );
};
