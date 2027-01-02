import React, { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, Copy, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { CategoryPickerPage, CategoryTarget } from "../components/CategoryPickerPage";
import { CategoryIcon } from "../components/CategoryVisuals";
import { cardSurfaceStyle } from "../components/ColorPalette";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CurrencyInput } from "../components/CurrencyInput";
import {
  apiFetch,
  BudgetItem,
  BudgetStatusResponse,
  CategoryDetail,
  createCategory,
  currentMonthKey,
  fetchCategoryDetails,
  formatIDR,
} from "../lib/api";
import { useTheme } from "../lib/theme";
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

export const Budgets: React.FC = () => {
  const { isDark } = useTheme();
  const [monthKey, setMonthKey] = useState<string>(currentMonthKey());
  const [data, setData] = useState<BudgetStatusResponse | null>(null);
  const [catDetails, setCatDetails] = useState<CategoryDetail[]>([]);
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [showAddPage, setShowAddPage] = useState(false);
  const [isFixSpending, setIsFixSpending] = useState(false);
  const [budgetName, setBudgetName] = useState("");
  const [editingBudgetMode, setEditingBudgetMode] = useState(false);
  const [editingBudgetId, setEditingBudgetId] = useState<number | null>(null);
  const [selectedTargets, setSelectedTargets] = useState<CategoryTarget[]>([]);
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
    try {
      const [res, cRes] = await Promise.all([
        apiFetch<BudgetStatusResponse>(`/api/budgets?month=${encodeURIComponent(mk)}`),
        fetchCategoryDetails("Semua").catch(() => ({ details: [] as CategoryDetail[] })),
      ]);
      setData(res);
      if (cRes.details && cRes.details.length > 0) {
        setCatDetails(cRes.details);
      }
      if (res.categories && res.categories.length > 0) {
        if (category !== "__UNLISTED__" && !res.categories.includes(category)) {
          setBudgetField("category", res.categories[0]);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat anggaran.");
    }
  };

  useEffect(() => {
    loadBudgets(monthKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthKey]);

  useEffect(() => {
    if (!showAddPage) return;
    const onBack = (e: Event) => {
      if (catPickerOpen) return;
      e.preventDefault();
      setShowAddPage(false);
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
  }, [showAddPage, catPickerOpen]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    const limitVal = parseFloat(limitAmount);
    const resolvedCategory =
      category === "__UNLISTED__" || !categoryOptions.includes(category)
        ? "Others"
        : category;
    if (!limitVal || limitVal <= 0) {
      setError("Batas nominal wajib diisi (> 0).");
      return;
    }
    const effectiveTargets: CategoryTarget[] =
      selectedTargets.length > 0
        ? selectedTargets
        : [{ category: resolvedCategory, subcategory }];
    if (effectiveTargets.length === 0) {
      setError("Pilih minimal 1 kategori atau subkategori.");
      return;
    }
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
    const initialMulti: CategoryTarget[] =
      selectedTargets.length > 0
        ? selectedTargets
        : category
        ? [{ category, subcategory }]
        : [];
    return (
      <CategoryPickerPage
        title="Pilih Kategori / Subkategori"
        categories={catDetails}
        selectedCategory={category}
        selectedSubcategory={subcategory}
        allowSubcategories
        multiSelect
        selectedTargets={initialMulti}
        onConfirmMultiple={(targets) => {
          setSelectedTargets(targets);
          if (targets[0]) {
            setBudgetField("category", targets[0].category);
            setBudgetField(
              "subcategory",
              targets.length === 1 ? targets[0].subcategory : ""
            );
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
                    : category === "__UNLISTED__"
                    ? "Others"
                    : subcategory
                    ? `${category} · ${subcategory}`
                    : category}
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
          <button
            type="button"
            onClick={() => {
              setEditingBudgetMode(false);
              setEditingBudgetId(null);
              setSelectedTargets([]);
              setIsFixSpending(false);
              setBudgetName("");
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
      {data && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {data.items.map((item) => {
            const barWidth = Math.min(100, item.utilization_pct);
            const catStyle = data.category_styles?.[item.category];
            const accentColor = catStyle?.color || "#0F766E";

            return (
              <div
                key={item.id}
                className="rounded-xl border p-4 shadow-sm"
                style={cardSurfaceStyle(accentColor, false, isDark)}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white"
                      style={{ backgroundColor: accentColor }}
                    >
                      <CategoryIcon icon={catStyle?.icon || "tag"} className="h-4 w-4" />
                    </div>
                    <div>
                      <h3 className="flex items-center gap-1.5 text-base font-bold text-slate-900">
                        <span>{item.name || item.subcategory || item.category}</span>
                        {item.is_fix_spending && (
                          <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            FIX
                          </span>
                        )}
                      </h3>
                      <div className="text-xs text-slate-500">
                        {item.targets && item.targets.length > 1
                          ? `${item.targets
                              .map((t) => (t.subcategory ? t.subcategory : t.category))
                              .join(", ")} · `
                          : item.subcategory
                          ? `${item.category} · ${item.subcategory} · `
                          : item.name && item.name !== item.category
                          ? `${item.category} · `
                          : ""}
                        Batas: {formatIDR(item.limit_amount)}
                        {item.rollover_amount > 0 &&
                          ` + Rollover ${formatIDR(item.rollover_amount)}`}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                        BADGE_CLASS[item.status]
                      }`}
                    >
                      {item.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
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
                      }}
                      title="Edit anggaran"
                      aria-label="Edit anggaran"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-teal-700"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDeleteBudget(item)}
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
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500 md:col-span-2">
              Belum ada anggaran yang ditetapkan untuk bulan {monthKey}. Tambahkan kategori di atas.
            </div>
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
    </div>
  );
};
