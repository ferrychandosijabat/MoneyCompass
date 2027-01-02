import React, { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ArrowLeft, ArrowUpDown, ChevronRight, Copy, Loader2, Pencil, PieChart, Plus, RotateCcw, Trash2 } from "lucide-react";
import { CategoryPickerPage, CategoryTarget } from "../components/CategoryPickerPage";
import { CategoryIcon } from "../components/CategoryVisuals";
import { cardSurfaceStyle } from "../components/ColorPalette";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CurrencyInput } from "../components/CurrencyInput";
import { DailyTransactionList } from "../components/DailyTransactionList";
import { EmptyState } from "../components/EmptyState";
import { PageLoadingBanner, PageLoadingSkeleton } from "../components/PageLoading";
import { ReorderListSheet } from "../components/ReorderListSheet";
import {
  apiFetch,
  BudgetItem,
  BudgetStatusResponse,
  CategoryDetail,
  CategoryStyle,
  createCategory,
  currentMonthKey,
  fetchCategoryDetails,
  fetchWallets,
  formatIDR,
  reorderBudgetsApi,
  TransactionRow,
} from "../lib/api";
import { useTheme } from "../lib/theme";
import { useFullscreenPage } from "../lib/fullscreen";
import { notifyFeedback } from "../lib/feedback";
import { useFormDraft } from "../lib/useFormDraft";

const BADGE_CLASS: Record<string, string> = {
  SAFE: "border-emerald-300 bg-emerald-100 text-emerald-800",
  "NEAR LIMIT": "border-amber-300 bg-amber-100 text-amber-900",
  "OVER BUDGET": "border-red-300 bg-red-100 text-red-800",
};

const BAR_CLASS: Record<string, string> = {
  SAFE: "bg-emerald-600",
  "NEAR LIMIT": "bg-amber-500",
  "OVER BUDGET": "bg-red-600",
};

const FALLBACK_CATEGORIES = [
  "Belanja",
  "IndiHome",
  "Kos",
  "Laundry",
  "Listrik",
  "Makan",
  "Obat",
  "Pulsa/Kuota",
  "Transportasi",
  "YouTube Premium",
  "Others",
];

interface BudgetsProps {
  accountId?: number | null;
  refreshToken?: number;
  onOpenTransaction?: (tx: TransactionRow) => void;
}

function getMonthBounds(mk: string): { start: string; end: string; daysInMonth: number; label: string; stateLabel: string } {
  const [y, m] = mk.split("-").map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const start = `${mk}-01`;
  const end = `${mk}-${String(lastDay).padStart(2, "0")}`;
  const monthName = new Date(y, m - 1, 1).toLocaleDateString("id-ID", { month: "short" });
  const label = `1–${lastDay} ${monthName} ${y}`;
  const nowMk = currentMonthKey();
  const stateLabel = mk < nowMk ? "Selesai" : mk > nowMk ? "Mendatang" : "Berjalan";
  return { start, end, daysInMonth: lastDay, label, stateLabel };
}

function budgetMatchesTx(item: BudgetItem, tx: TransactionRow): boolean {
  if (tx.type !== "Expense") return false;
  const targets =
    item.targets && item.targets.length > 0
      ? item.targets
      : [{ category: item.category, subcategory: item.subcategory || "" }];
  return targets.some(
    (t) =>
      t.category === tx.category &&
      (!t.subcategory || t.subcategory === (tx.subcategory || ""))
  );
}

export const Budgets: React.FC<BudgetsProps> = ({
  accountId = null,
  refreshToken = 0,
  onOpenTransaction,
}) => {
  const { isDark } = useTheme();
  const [monthKey, setMonthKey] = useState<string>(currentMonthKey());
  const [data, setData] = useState<BudgetStatusResponse | null>(null);
  const [catDetails, setCatDetails] = useState<CategoryDetail[]>([]);
  const [walletStyles, setWalletStyles] = useState<Record<string, CategoryStyle>>({});
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [showAddPage, setShowAddPage] = useState(false);
  const [detailBudgetId, setDetailBudgetId] = useState<number | null>(null);
  const [detailViewAll, setDetailViewAll] = useState(false);
  const [detailFilterKey, setDetailFilterKey] = useState<string | null>(null);
  const [monthExpenses, setMonthExpenses] = useState<TransactionRow[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  useFullscreenPage(showAddPage || catPickerOpen);
  const [isFixSpending, setIsFixSpending] = useState(false);
  const [budgetName, setBudgetName] = useState("");
  const [editingBudgetMode, setEditingBudgetMode] = useState(false);
  const [editingBudgetId, setEditingBudgetId] = useState<number | null>(null);
  const [selectedTargets, setSelectedTargets] = useState<CategoryTarget[]>([]);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [pendingDeleteBudget, setPendingDeleteBudget] = useState<BudgetItem | null>(null);
  const {
    draft: budgetDraft,
    setField: setBudgetField,
    isDirty: budgetIsDirty,
    clearDraft: clearBudgetDraft,
    confirmAndDiscard: confirmDiscardBudget,
  } = useFormDraft(
    "mc_draft_budgets_form",
    {
      category: "Makan",
      subcategory: "",
      limitAmount: "1500000",
      rollover: false,
    },
    ["category", "limitAmount", "rollover"]
  );
  const category = budgetDraft.category;
  const subcategory = budgetDraft.subcategory || "";
  const limitAmount = budgetDraft.limitAmount;
  const rollover = budgetDraft.rollover;

  const [copyWithRollover, setCopyWithRollover] = useState(true);
  const [copyBusy, setCopyBusy] = useState(false);
  const [showAddCat, setShowAddCat] = useState(false);
  const [newCatInput, setNewCatInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const categoryOptions =
    data?.categories && data.categories.length > 0 ? data.categories : FALLBACK_CATEGORIES;

  const loadBudgets = async (mk = monthKey) => {
    setError(null);
    setListLoading(true);
    try {
      const [res, cRes, ws] = await Promise.all([
        apiFetch<BudgetStatusResponse>(`/api/budgets?month=${encodeURIComponent(mk)}`),
        fetchCategoryDetails("Semua").catch(() => ({ details: [] as CategoryDetail[] })),
        fetchWallets(false, true, accountId).catch(() => []),
      ]);
      setData(res);
      if (cRes.details && cRes.details.length > 0) {
        setCatDetails(cRes.details);
      }
      setWalletStyles(
        Object.fromEntries(ws.map((w) => [w.name, { color: w.color, icon: w.icon }]))
      );
      if (res.categories && res.categories.length > 0) {
        if (category !== "__UNLISTED__" && !res.categories.includes(category)) {
          setBudgetField("category", res.categories[0]);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat anggaran.");
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    loadBudgets(monthKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthKey, refreshToken]);

  const loadDetailTransactions = async (mk = monthKey) => {
    const bounds = getMonthBounds(mk);
    setDetailLoading(true);
    try {
      const params = new URLSearchParams({
        start_dt: `${bounds.start} 00:00:00`,
        end_dt: `${bounds.end} 23:59:59`,
        tx_type: "Expense",
      });
      const res = await apiFetch<{ items: TransactionRow[] }>(
        `/api/transactions?${params.toString()}`
      );
      setMonthExpenses(res.items || []);
    } catch {
      setMonthExpenses([]);
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (detailBudgetId !== null) {
      loadDetailTransactions(monthKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailBudgetId, monthKey, refreshToken]);

  useEffect(() => {
    setDetailBudgetId(null);
    setDetailViewAll(false);
    setDetailFilterKey(null);
  }, [monthKey]);

  useEffect(() => {
    if (!showAddPage && detailBudgetId === null) return;
    const onBack = (e: Event) => {
      if (catPickerOpen) return;
      if (showAddPage) {
        e.preventDefault();
        setShowAddPage(false);
        return;
      }
      if (detailViewAll) {
        e.preventDefault();
        setDetailViewAll(false);
        setDetailFilterKey(null);
        return;
      }
      if (detailBudgetId !== null) {
        e.preventDefault();
        setDetailBudgetId(null);
      }
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
  }, [showAddPage, catPickerOpen, detailBudgetId, detailViewAll]);

  const detailBudget = useMemo(
    () => (detailBudgetId !== null ? data?.items.find((b) => b.id === detailBudgetId) || null : null),
    [data, detailBudgetId]
  );

  const detailMatchedTxs = useMemo(
    () => (detailBudget ? monthExpenses.filter((tx) => budgetMatchesTx(detailBudget, tx)) : []),
    [detailBudget, monthExpenses]
  );

  const detailFilteredTxs = useMemo(() => {
    if (!detailFilterKey) return detailMatchedTxs;
    return detailMatchedTxs.filter(
      (tx) => `${tx.category}::${tx.subcategory || ""}` === detailFilterKey
    );
  }, [detailMatchedTxs, detailFilterKey]);

  const detailBreakdown = useMemo(() => {
    const map = new Map<
      string,
      { key: string; category: string; subcategory: string; count: number; total: number }
    >();
    for (const tx of detailMatchedTxs) {
      const sub = tx.subcategory || "";
      const key = `${tx.category}::${sub}`;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.total += Math.abs(tx.amount);
      } else {
        map.set(key, {
          key,
          category: tx.category,
          subcategory: sub,
          count: 1,
          total: Math.abs(tx.amount),
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [detailMatchedTxs]);

  const detailChartData = useMemo(() => {
    const bounds = getMonthBounds(monthKey);
    const nowMk = currentMonthKey();
    const dailyTotals = new Map<number, number>();
    let maxTxDay = 0;
    for (const tx of detailMatchedTxs) {
      const day = parseInt(String(tx.timestamp).slice(8, 10), 10);
      if (day >= 1 && day <= bounds.daysInMonth) {
        dailyTotals.set(day, (dailyTotals.get(day) || 0) + Math.abs(tx.amount));
        if (day > maxTxDay) maxTxDay = day;
      }
    }
    const lastDayToPlot =
      monthKey < nowMk
        ? bounds.daysInMonth
        : monthKey === nowMk
        ? Math.min(bounds.daysInMonth, Math.max(new Date().getDate(), maxTxDay, 1))
        : Math.max(maxTxDay, 1);

    let running = 0;
    const shortMon = new Date(
      Number(monthKey.slice(0, 4)),
      Number(monthKey.slice(5, 7)) - 1,
      1
    ).toLocaleDateString("id-ID", { month: "short" });
    const points: { day: number; label: string; cumulative: number; daily: number }[] = [];
    for (let d = 1; d <= lastDayToPlot; d++) {
      const dayAmt = Math.round(dailyTotals.get(d) || 0);
      running += dayAmt;
      points.push({
        day: d,
        label: `${shortMon} ${d}`,
        cumulative: Math.round(running),
        daily: dayAmt,
      });
    }
    return points;
  }, [detailMatchedTxs, monthKey]);

  const openEditBudgetItem = (item: BudgetItem) => {
    setEditingBudgetMode(true);
    setEditingBudgetId(item.id);
    setBudgetField("category", item.category);
    setBudgetField("subcategory", item.subcategory || "");
    setSelectedTargets(
      item.targets && item.targets.length > 0
        ? item.targets
        : [{ category: item.category, subcategory: item.subcategory || "" }]
    );
    setBudgetField("limitAmount", String(item.limit_amount));
    setBudgetField("rollover", Boolean(item.rollover_enabled));
    setIsFixSpending(Boolean(item.is_fix_spending));
    setBudgetName(item.name || "");
    setShowAddPage(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const limitVal = parseFloat(limitAmount);
    if (!limitVal || limitVal <= 0) {
      setError("Batas nominal wajib diisi (> 0).");
      return;
    }
    if (selectedTargets.length === 0) {
      setError("Pilih minimal 1 kategori atau subkategori.");
      return;
    }
    const effectiveTargets: CategoryTarget[] = selectedTargets;
    try {
      await apiFetch("/api/budgets", {
        method: "POST",
        body: JSON.stringify({
          category: effectiveTargets[0].category,
          subcategory: effectiveTargets.length === 1 ? effectiveTargets[0].subcategory : "",
          targets: effectiveTargets,
          budget_id: editingBudgetId,
          month_key: monthKey,
          limit_amount: limitVal,
          rollover_enabled: rollover,
          is_fix_spending: isFixSpending,
          name: budgetName.trim(),
        }),
      });
      const label =
        budgetName.trim() ||
        effectiveTargets
          .map((t) => (t.subcategory ? `${t.category} · ${t.subcategory}` : t.category))
          .join(", ");
      notifyFeedback("success", `Anggaran "${label}" untuk ${monthKey} tersimpan.`);
      clearBudgetDraft({
        category: effectiveTargets[0].category,
        subcategory: effectiveTargets.length === 1 ? effectiveTargets[0].subcategory : "",
        limitAmount: "1500000",
        rollover: false,
      });
      setSelectedTargets([]);
      setIsFixSpending(false);
      setBudgetName("");
      setEditingBudgetMode(false);
      setEditingBudgetId(null);
      setShowAddPage(false);
      await loadBudgets(monthKey);
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menyimpan anggaran.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleCopyPreviousMonth = async () => {
    setCopyBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await apiFetch<{
        source_month: string;
        target_month: string;
        copied_count: number;
        skipped_count: number;
        status: BudgetStatusResponse;
      }>("/api/budgets/copy-previous", {
        method: "POST",
        body: JSON.stringify({
          month_key: monthKey,
          enable_rollover: copyWithRollover,
          overwrite: false,
        }),
      });
      setData(res.status);
      if (res.copied_count === 0 && res.skipped_count === 0) {
        const msg = `Tidak ada anggaran di bulan sebelumnya (${res.source_month}) untuk disalin.`;
        setInfo(msg);
        notifyFeedback("info", msg);
      } else {
        const msg =
          `Berhasil menyalin ${res.copied_count} anggaran dari ${res.source_month} ke ${res.target_month}` +
          (res.skipped_count > 0 ? ` (${res.skipped_count} kategori sudah ada & dilewati).` : ".");
        setInfo(msg);
        notifyFeedback("success", msg);
      }
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menyalin anggaran bulan lalu.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    } finally {
      setCopyBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiFetch(`/api/budgets/${id}`, { method: "DELETE" });
      notifyFeedback("success", "Anggaran berhasil dihapus.");
      await loadBudgets(monthKey);
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menghapus anggaran.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleQuickAddCategory = async () => {
    if (!newCatInput.trim()) return;
    setError(null);
    setInfo(null);
    try {
      const res = await createCategory(newCatInput.trim());
      setNewCatInput("");
      setShowAddCat(false);
      await loadBudgets(monthKey);
      setBudgetField("category", res.category);
      setInfo(`Kategori "${res.category}" ditambahkan.`);
      notifyFeedback("success", `Kategori "${res.category}" ditambahkan.`);
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menambah kategori.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  if (catPickerOpen) {
    return (
      <CategoryPickerPage
        title="Pilih Kategori / Subkategori"
        categories={catDetails}
        selectedCategory={category}
        selectedSubcategory={subcategory}
        allowSubcategories
        multiSelect
        selectedTargets={selectedTargets}
        onConfirmMultiple={(targets) => {
          setSelectedTargets(targets);
          if (targets[0]) {
            setBudgetField("category", targets[0].category);
            setBudgetField(
              "subcategory",
              targets.length === 1 ? targets[0].subcategory : ""
            );
          } else {
            setBudgetField("category", "");
            setBudgetField("subcategory", "");
          }
          setCatPickerOpen(false);
        }}
        onSelect={(catName, subName) => {
          setBudgetField("category", catName);
          setBudgetField("subcategory", subName);
          setSelectedTargets([{ category: catName, subcategory: subName }]);
          setCatPickerOpen(false);
        }}
        onBack={() => setCatPickerOpen(false)}
      />
    );
  }

  if (showAddPage) {
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <button
          type="button"
          onClick={() => setShowAddPage(false)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali
        </button>

        {error && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
            {error}
          </div>
        )}

        <form
          onSubmit={handleSave}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <h2 className="text-base font-bold text-slate-900">
            {editingBudgetMode ? "Edit Anggaran" : "Tambah Anggaran"} ({monthKey})
          </h2>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setIsFixSpending(false)}
              className={`rounded-lg py-2 text-xs font-semibold transition ${
                !isFixSpending ? "bg-teal-700 text-white shadow-sm" : "text-slate-600"
              }`}
            >
              Budget Variabel
            </button>
            <button
              type="button"
              onClick={() => setIsFixSpending(true)}
              className={`rounded-lg py-2 text-xs font-semibold transition ${
                isFixSpending ? "bg-teal-700 text-white shadow-sm" : "text-slate-600"
              }`}
            >
              Fix Spending
            </button>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Nama Label (opsional)
            </label>
            <input
              value={budgetName}
              maxLength={50}
              onChange={(e) => setBudgetName(e.target.value)}
              placeholder={isFixSpending ? "Contoh: Sewa Kos" : "Contoh: Makan Harian"}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-700">
                Kategori
              </label>
              <button
                type="button"
                onClick={() => setShowAddCat((v) => !v)}
                className="text-[11px] font-semibold text-teal-700 hover:underline"
              >
                {showAddCat ? "Tutup" : "+ Tambah Kategori"}
              </button>
            </div>
            {showAddCat && (
              <div className="mb-2 flex gap-1">
                <input
                  value={newCatInput}
                  onChange={(e) => setNewCatInput(e.target.value)}
                  placeholder="Nama kategori..."
                  className="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={handleQuickAddCategory}
                  className="whitespace-nowrap rounded-lg bg-teal-700 px-2.5 py-1 text-xs font-semibold text-white"
                >
                  Simpan
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setCatPickerOpen(true)}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-2 truncate font-medium text-slate-900">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                  style={{
                    backgroundColor:
                      catDetails.find((c) => c.name === category)?.color ||
                      data?.category_styles?.[category]?.color ||
                      "#0F766E",
                  }}
                >
                  <CategoryIcon
                    icon={
                      catDetails.find((c) => c.name === category)?.icon ||
                      data?.category_styles?.[category]?.icon ||
                      "tag"
                    }
                    className="h-3 w-3"
                  />
                </span>
                <span className="truncate">
                  {selectedTargets.length > 1
                    ? `${selectedTargets.length} kategori/subkategori dipilih`
                    : selectedTargets.length === 1
                    ? selectedTargets[0].subcategory
                      ? `${selectedTargets[0].category} · ${selectedTargets[0].subcategory}`
                      : selectedTargets[0].category
                    : "Pilih kategori atau subkategori..."}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
            {selectedTargets.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selectedTargets.map((t) => {
                  const key = `${t.category}::${t.subcategory}`;
                  return (
                    <span
                      key={key}
                      className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800"
                    >
                      <span>{t.subcategory ? `${t.category} · ${t.subcategory}` : t.category}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedTargets((prev) =>
                            prev.filter(
                              (x) =>
                                !(x.category === t.category && x.subcategory === t.subcategory)
                            )
                          )
                        }
                        aria-label="Hapus pilihan"
                        className="ml-0.5 hover:text-red-600"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Batas Anggaran (IDR)
            </label>
            <CurrencyInput
              value={limitAmount}
              onValueChange={(raw) => setBudgetField("limitAmount", raw)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              checked={rollover}
              onChange={(e) => setBudgetField("rollover", e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-700"
            />
            Aktifkan Rollover Bulan Lalu
          </label>
          <div className="flex items-center gap-2 pt-2">
            <button
              type="submit"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <Plus className="h-4 w-4" />
              Simpan Anggaran
            </button>
            {budgetIsDirty && (
              <button
                type="button"
                title="Reset draf form"
                onClick={() => confirmDiscardBudget()}
                className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-slate-50 px-3 py-2.5 text-slate-700 hover:bg-slate-100"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  if (detailBudget && detailViewAll) {
    const bounds = getMonthBounds(monthKey);
    const activeFilterLabel = detailFilterKey
      ? detailBreakdown.find((b) => b.key === detailFilterKey)
      : null;
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <button
          type="button"
          onClick={() => {
            setDetailViewAll(false);
            setDetailFilterKey(null);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali ke Detail {detailBudget.name || detailBudget.subcategory || detailBudget.category}
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">
            {detailBudget.name || detailBudget.subcategory || detailBudget.category}
            {activeFilterLabel
              ? ` · ${activeFilterLabel.subcategory || activeFilterLabel.category}`
              : ""}
          </h2>
          <p className="text-xs text-slate-500">
            {bounds.label} · {detailFilteredTxs.length} transaksi
          </p>
        </div>

        <DailyTransactionList
          transactions={detailFilteredTxs}
          categoryStyles={data?.category_styles}
          walletStyles={walletStyles}
          incomeColor="#059669"
          expenseColor="#DC2626"
          emptyMessage="Belum ada transaksi untuk anggaran ini."
          onOpenTransaction={onOpenTransaction}
          onTransactionsChanged={async () => {
            await loadBudgets(monthKey);
            await loadDetailTransactions(monthKey);
          }}
          accountId={accountId}
        />
      </div>
    );
  }

  if (detailBudget) {
    const bounds = getMonthBounds(monthKey);
    const catStyle = data?.category_styles?.[detailBudget.category];
    const accentColor = catStyle?.color || "#0F766E";
    const isOver = detailBudget.remaining_amount < 0;
    const elapsedDays = Math.max(1, detailChartData.length);
    const avgPerDay = Math.floor(detailBudget.spent_amount / elapsedDays);
    const nowMk = currentMonthKey();
    const remainingDaysInclusive =
      monthKey < nowMk
        ? 0
        : monthKey === nowMk
        ? Math.max(1, bounds.daysInMonth - new Date().getDate() + 1)
        : bounds.daysInMonth;
    const availablePerDay =
      remainingDaysInclusive > 0
        ? Math.floor(Math.max(0, detailBudget.remaining_amount) / remainingDaysInclusive)
        : 0;
    const targetListLabel =
      detailBudget.targets && detailBudget.targets.length > 0
        ? detailBudget.targets
            .map((t) => (t.subcategory ? `${t.category} · ${t.subcategory}` : t.category))
            .join(", ")
        : detailBudget.subcategory
        ? `${detailBudget.category} · ${detailBudget.subcategory}`
        : detailBudget.category;
    const tooltipStyle: React.CSSProperties = {
      backgroundColor: isDark ? "#0F172A" : "#FFFFFF",
      border: isDark ? "1px solid #334155" : "1px solid #E2E8F0",
      borderRadius: "10px",
      color: isDark ? "#F8FAFC" : "#0F172A",
      fontSize: "12px",
      padding: "8px 12px",
    };

    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setDetailBudgetId(null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
            Kembali
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openEditBudgetItem(detailBudget)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => setPendingDeleteBudget(detailBudget)}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Hapus
            </button>
          </div>
        </div>

        {/* Summary Card */}
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div>
            <div className="flex items-center gap-2">
              <span
                className="h-3 w-3 shrink-0 rounded-full"
                style={{ backgroundColor: accentColor }}
              />
              <h2 className="text-xl font-extrabold text-slate-900">
                {detailBudget.name || detailBudget.subcategory || detailBudget.category}
              </h2>
              {detailBudget.is_fix_spending && (
                <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                  FIX
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {bounds.label} · {bounds.stateLabel}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Terpakai</div>
              <div className="mt-0.5 text-xl font-extrabold tabular-nums text-slate-900">
                {formatIDR(detailBudget.spent_amount)}
              </div>
            </div>
            <div className="text-right">
              <div className="text-xs font-medium text-slate-500">
                {isOver ? "Melebihi" : "Sisa"}
              </div>
              <div
                className={`mt-0.5 text-xl font-extrabold tabular-nums ${
                  isOver ? "text-red-500" : "text-emerald-600"
                }`}
              >
                {formatIDR(Math.abs(detailBudget.remaining_amount))}
              </div>
            </div>
          </div>

          <div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full rounded-full transition-all ${BAR_CLASS[detailBudget.status]}`}
                style={{ width: `${Math.min(100, detailBudget.utilization_pct)}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-xs font-medium text-slate-500">
              <span>
                Budget {formatIDR(detailBudget.effective_limit)}
                {detailBudget.rollover_amount > 0 &&
                  ` (termasuk rollover ${formatIDR(detailBudget.rollover_amount)})`}
              </span>
              <span className="font-bold text-slate-700">
                {detailBudget.utilization_pct.toFixed(1)}%
              </span>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3 text-xs">
            <div className="font-semibold text-slate-500">Kategori</div>
            <div className="mt-0.5 font-semibold text-slate-800">{targetListLabel}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">Monthly</div>
          </div>
        </div>

        {/* Spending Over Time (Cumulative AreaChart) */}
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Spending over time</h3>
            {detailLoading && <Loader2 className="h-4 w-4 animate-spin text-teal-600" />}
          </div>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={detailChartData}
                margin={{ top: 10, right: 20, left: -12, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="budgetSpendGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={accentColor} stopOpacity={0.45} />
                    <stop offset="95%" stopColor={accentColor} stopOpacity={0.05} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10 }}
                  ticks={
                    detailChartData.length > 1
                      ? [detailChartData[0].label, detailChartData[detailChartData.length - 1].label]
                      : detailChartData.length === 1
                      ? [detailChartData[0].label]
                      : undefined
                  }
                  interval={0}
                />
                <YAxis
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v: number) =>
                    v >= 1_000_000
                      ? `${(v / 1_000_000).toFixed(1)}jt`
                      : v >= 1_000
                      ? `${Math.round(v / 1_000)}rb`
                      : String(v)
                  }
                />
                <Tooltip
                  formatter={(v: number, _name: string, props: { payload?: { daily?: number } }) => {
                    const dayAmt = props?.payload?.daily ?? 0;
                    return [
                      dayAmt > 0
                        ? `${formatIDR(v)} (+${formatIDR(dayAmt)} hari ini)`
                        : formatIDR(v),
                      "Total s/d hari ini",
                    ];
                  }}
                  contentStyle={tooltipStyle}
                  labelStyle={{
                    color: isDark ? "#CBD5E1" : "#334155",
                    fontWeight: 700,
                    marginBottom: "2px",
                  }}
                />
                <ReferenceLine
                  y={detailBudget.effective_limit}
                  stroke="#F87171"
                  strokeDasharray="4 4"
                  label={{
                    value: formatIDR(detailBudget.effective_limit),
                    position: "insideTopRight",
                    fill: "#F87171",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cumulative"
                  stroke={accentColor}
                  strokeWidth={2.5}
                  fill="url(#budgetSpendGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-3">
            <div>
              <div className="text-xs text-slate-500">Rata-rata per hari</div>
              <div className="mt-0.5 text-lg font-extrabold tabular-nums text-slate-900">
                {formatIDR(avgPerDay)}
              </div>
            </div>
            {remainingDaysInclusive > 0 && (
              <div className="text-right">
                <div className="text-xs text-slate-500">
                  Tersedia per hari ({remainingDaysInclusive} hr)
                </div>
                <div
                  className={`mt-0.5 text-lg font-extrabold tabular-nums ${
                    isOver ? "text-red-500" : "text-emerald-600"
                  }`}
                >
                  {formatIDR(availablePerDay)}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Spending by category / subcategory */}
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Spending by category</h3>
            <button
              type="button"
              onClick={() => {
                setDetailFilterKey(null);
                setDetailViewAll(true);
              }}
              className="text-xs font-semibold text-teal-600 hover:underline"
            >
              Lihat Semua
            </button>
          </div>

          {detailBreakdown.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-500">
              Belum ada transaksi pada periode ini.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {detailBreakdown.map((b) => {
                const st = data?.category_styles?.[b.category];
                const col = st?.color || accentColor;
                return (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => {
                      setDetailFilterKey(b.key);
                      setDetailViewAll(true);
                    }}
                    className="flex w-full items-center justify-between gap-3 py-2.5 text-left transition hover:bg-slate-50"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white"
                        style={{ backgroundColor: col }}
                      >
                        <CategoryIcon icon={st?.icon || "tag"} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold text-slate-900">
                          {b.subcategory || b.category}
                        </div>
                        <div className="text-xs text-slate-500">
                          {b.subcategory ? `${b.category} · ` : ""}
                          {b.count} transaksi
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="text-sm font-bold tabular-nums text-slate-900">
                        {formatIDR(b.total)}
                      </span>
                      <ChevronRight className="h-4 w-4 text-slate-400" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <ConfirmDialog
          open={pendingDeleteBudget !== null}
          title="Hapus Anggaran?"
          description={
            pendingDeleteBudget
              ? `Hapus anggaran "${pendingDeleteBudget.name || pendingDeleteBudget.subcategory || pendingDeleteBudget.category}" untuk ${pendingDeleteBudget.month_key}?`
              : ""
          }
          confirmLabel="Ya, Hapus"
          cancelLabel="Batal"
          danger
          onConfirm={async () => {
            if (pendingDeleteBudget) {
              await handleDelete(pendingDeleteBudget.id);
              setDetailBudgetId(null);
            }
            setPendingDeleteBudget(null);
          }}
          onCancel={() => setPendingDeleteBudget(null)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">Anggaran Bulanan</h2>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={monthKey}
            onChange={(e) => setMonthKey(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium"
          />
          <button
            type="button"
            disabled={copyBusy}
            onClick={handleCopyPreviousMonth}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-60"
          >
            <Copy className="h-3.5 w-3.5" />
            Salin Bulan Lalu
          </button>
          {data && data.items.length > 1 && (
            <button
              type="button"
              onClick={() => setReorderOpen(true)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              Atur Urutan
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setEditingBudgetMode(false);
              setEditingBudgetId(null);
              setSelectedTargets([]);
              setIsFixSpending(false);
              setBudgetName("");
              clearBudgetDraft({
                category: "",
                subcategory: "",
                limitAmount: "",
                rollover: false,
              });
              setShowAddPage(true);
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800"
          >
            <Plus className="h-4 w-4" />
            Tambah Anggaran
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {error}
        </div>
      )}

      {/* Budget Cards */}
      {listLoading && data && (
        <PageLoadingBanner label="Memperbarui anggaran..." />
      )}
      {listLoading && !data ? (
        <PageLoadingSkeleton label="Memuat anggaran..." count={4} columnsClass="md:grid-cols-2" />
      ) : data && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {data.items.map((item) => {
            const barWidth = Math.min(100, item.utilization_pct);
            const catStyle = data.category_styles?.[item.category];
            const accentColor = catStyle?.color || "#0F766E";

            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setDetailFilterKey(null);
                  setDetailViewAll(false);
                  setDetailBudgetId(item.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setDetailFilterKey(null);
                    setDetailViewAll(false);
                    setDetailBudgetId(item.id);
                  }
                }}
                className="cursor-pointer rounded-xl border p-4 shadow-sm transition hover:border-teal-500/60"
                style={cardSurfaceStyle(accentColor, false, isDark)}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white"
                      style={{ backgroundColor: accentColor }}
                    >
                      <CategoryIcon icon={catStyle?.icon || "tag"} className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="flex min-w-0 items-center gap-1.5 text-base font-bold text-slate-900">
                        <span className="truncate">{item.name || item.subcategory || item.category}</span>
                      </h3>
                      <div className="text-xs font-medium text-slate-500">
                        Budget: {formatIDR(item.effective_limit)}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.status === "OVER BUDGET" && (
                      <span
                        className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                          BADGE_CLASS[item.status]
                        }`}
                      >
                        {item.status}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditBudgetItem(item);
                      }}
                      title="Edit anggaran"
                      aria-label="Edit anggaran"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-teal-700"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDeleteBudget(item);
                      }}
                      title="Hapus anggaran"
                      aria-label="Hapus anggaran"
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full transition-all ${BAR_CLASS[item.status]}`}
                    style={{ width: `${barWidth}%` }}
                  />
                </div>

                <div className="mt-2 flex flex-wrap justify-between text-xs font-medium text-slate-700">
                  <span>
                    Terpakai: <strong>{formatIDR(item.spent_amount)}</strong> (
                    {item.utilization_pct.toFixed(1)}%)
                  </span>
                  <span
                    className={
                      item.remaining_amount >= 0 ? "text-emerald-700" : "text-red-700"
                    }
                  >
                    Sisa: <strong>{formatIDR(item.remaining_amount, true)}</strong>
                  </span>
                </div>
              </div>
            );
          })}

          {data.items.length === 0 && (
            <EmptyState
              className="md:col-span-2"
              icon={<PieChart className="h-7 w-7" />}
              title="Belum Ada Anggaran"
              description={`Atur batas anggaran untuk bulan ${monthKey} agar pengeluaran akun ini lebih terkontrol.`}
              actionLabel="Tambah Anggaran"
              onAction={() => {
                setEditingBudgetMode(false);
                setEditingBudgetId(null);
                setSelectedTargets([]);
                setIsFixSpending(false);
                setBudgetName("");
                clearBudgetDraft({
                  category: "",
                  subcategory: "",
                  limitAmount: "",
                  rollover: false,
                });
                setShowAddPage(true);
              }}
            />
          )}
        </div>
      )}

      {/* Unbudgeted Expenses */}
      {data && data.unbudgeted_expenses.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-2 text-sm font-bold text-slate-900">
            Pengeluaran Kategori Tanpa Anggaran ({monthKey})
          </h3>
          <div className="flex flex-wrap gap-2">
            {data.unbudgeted_expenses.map((u) => (
              <button
                key={u.category}
                onClick={() => {
                  setEditingBudgetMode(false);
                  setEditingBudgetId(null);
                  setSelectedTargets([
                    {
                      category: categoryOptions.includes(u.category) ? u.category : "Others",
                      subcategory: "",
                    },
                  ]);
                  setIsFixSpending(false);
                  setBudgetName("");
                  setBudgetField(
                    "category",
                    categoryOptions.includes(u.category) ? u.category : "__UNLISTED__"
                  );
                  setBudgetField("limitAmount", String(Math.round(u.spent_amount)));
                  setShowAddPage(true);
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-teal-500"
              >
                {u.category}: <strong>{formatIDR(u.spent_amount)}</strong> (+ Atur Batas)
              </button>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={pendingDeleteBudget !== null}
        title="Hapus Anggaran?"
        description={
          pendingDeleteBudget
            ? `Anggaran "${pendingDeleteBudget.name || pendingDeleteBudget.category}" (${formatIDR(pendingDeleteBudget.limit_amount)}) akan dihapus permanen.`
            : ""
        }
        confirmLabel="Ya, Hapus"
        cancelLabel="Batal"
        danger
        onConfirm={() => {
          if (pendingDeleteBudget) handleDelete(pendingDeleteBudget.id);
          setPendingDeleteBudget(null);
        }}
        onCancel={() => setPendingDeleteBudget(null)}
      />

      <ReorderListSheet
        open={reorderOpen}
        onClose={() => setReorderOpen(false)}
        title="Atur Urutan Anggaran"
        items={(data?.items || []).map((item) => {
          const catStyle = data?.category_styles?.[item.category];
          return {
            key: String(item.id),
            label: item.name || item.subcategory || item.category,
            color: catStyle?.color || "#0F766E",
            iconNode: <CategoryIcon icon={catStyle?.icon || "tag"} className="h-4 w-4" />,
          };
        })}
        onSave={async (orderedKeys) => {
          await reorderBudgetsApi(orderedKeys.map((k) => Number(k)));
          notifyFeedback("success", "Urutan anggaran berhasil disimpan.");
          await loadBudgets(monthKey);
        }}
      />
    </div>
  );
};
