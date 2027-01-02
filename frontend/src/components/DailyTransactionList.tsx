import React, { useMemo, useState } from "react";
import { ArrowLeftRight, CheckSquare, Paperclip, Square, Trash2 } from "lucide-react";
import { CategoryPickerPage } from "./CategoryPickerPage";
import { CategoryIcon } from "./CategoryVisuals";
import { ConfirmDialog } from "./ConfirmDialog";
import { WalletPickerPage } from "./WalletPickerPage";
import {
  bulkMutateTransactionsApi,
  CategoryDetail,
  CategoryStyle,
  fetchCategoryDetails,
  fetchWallets,
  formatIDR,
  TransactionRow,
  WalletBalance,
} from "../lib/api";
import { notifyFeedback } from "../lib/feedback";
import { resolveTransactionIconBg } from "../lib/formatters";

export function formatDayHeader(
  dayKey: string,
  locale: string
): { dayNum: string; weekday: string; monthYear: string } {
  const [y, m, d] = dayKey.split("-").map(Number);
  if (!y || !m || !d) return { dayNum: dayKey, weekday: "", monthYear: "" };
  const dt = new Date(y, m - 1, d);
  return {
    dayNum: String(d).padStart(2, "0"),
    weekday: dt.toLocaleDateString(locale, { weekday: "long" }),
    monthYear: dt.toLocaleDateString(locale, { month: "short", year: "numeric" }),
  };
}

interface DailyTransactionListProps {
  transactions: TransactionRow[];
  categoryStyles?: Record<string, CategoryStyle>;
  walletStyles?: Record<string, CategoryStyle>;
  /** When set to a specific wallet (not "Semua"), uses wallet_effect for net & row amounts. */
  walletScope?: string;
  dateLocale?: string;
  incomeColor?: string;
  expenseColor?: string;
  emptyMessage?: string;
  onOpenTransaction?: (tx: TransactionRow) => void;
  onDeleteTransaction?: (id: number) => void;
  onTransactionsChanged?: () => void | Promise<void>;
  accountId?: number | null;
}

export const DailyTransactionList: React.FC<DailyTransactionListProps> = ({
  transactions,
  categoryStyles,
  walletStyles,
  walletScope = "Semua",
  dateLocale = "id-ID",
  incomeColor = "#059669",
  expenseColor = "#DC2626",
  emptyMessage = "Belum ada transaksi.",
  onOpenTransaction,
  onDeleteTransaction,
  onTransactionsChanged,
  accountId = null,
}) => {
  const isSingleWallet = walletScope !== "Semua";
  const [pendingDeleteTx, setPendingDeleteTx] = useState<TransactionRow | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkConfirmDelete, setBulkConfirmDelete] = useState(false);
  const [bulkPicker, setBulkPicker] = useState<"category" | "wallet" | null>(null);
  const [pickerCategories, setPickerCategories] = useState<CategoryDetail[]>([]);
  const [pickerWallets, setPickerWallets] = useState<WalletBalance[]>([]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const openBulkPicker = async (kind: "category" | "wallet") => {
    try {
      if (kind === "category") {
        const cats = await fetchCategoryDetails();
        setPickerCategories(cats.details || []);
      } else {
        const ws = await fetchWallets(false, false, accountId);
        setPickerWallets(ws.filter((w) => !w.is_archived));
      }
      setBulkPicker(kind);
    } catch (e) {
      notifyFeedback("error", e instanceof Error ? e.message : "Gagal memuat daftar pilihan.");
    }
  };

  const runBulkAction = async (payload: {
    action: "delete" | "set_category" | "set_wallet";
    category?: string;
    subcategory?: string;
    wallet_raw?: string;
  }) => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await bulkMutateTransactionsApi({
        tx_ids: selectedIds,
        ...payload,
      });
      const label =
        payload.action === "delete"
          ? "dihapus"
          : payload.action === "set_category"
          ? "diubah kategorinya"
          : "dipindahkan dompetnya";
      notifyFeedback(
        "success",
        res.skipped > 0
          ? `${res.affected} transaksi ${label} (${res.skipped} dilewati).`
          : `${res.affected} transaksi ${label}.`
      );
      setSelectedIds([]);
      setSelectMode(false);
      setBulkPicker(null);
      await onTransactionsChanged?.();
    } catch (e) {
      notifyFeedback("error", e instanceof Error ? e.message : "Gagal menjalankan aksi massal.");
    } finally {
      setBulkBusy(false);
    }
  };

  const groupedByDay = useMemo(() => {
    const groups: { dayKey: string; items: TransactionRow[]; net: number }[] = [];
    const indexByDay = new Map<string, number>();

    for (const t of transactions) {
      const dayKey = String(t.timestamp).slice(0, 10);
      let idx = indexByDay.get(dayKey);
      if (idx === undefined) {
        idx = groups.length;
        indexByDay.set(dayKey, idx);
        groups.push({ dayKey, items: [], net: 0 });
      }
      groups[idx].items.push(t);
      if (isSingleWallet && t.wallet_effect !== undefined) {
        groups[idx].net += t.wallet_effect;
      } else if (t.type === "Income") {
        groups[idx].net += Math.abs(t.amount);
      } else if (t.type === "Expense") {
        groups[idx].net -= Math.abs(t.amount);
      }
    }
    return groups;
  }, [transactions, isSingleWallet]);

  if (groupedByDay.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white py-10 text-center text-xs text-slate-500 shadow-sm">
        {emptyMessage}
      </div>
    );
  }

  if (bulkPicker === "category") {
    return (
      <CategoryPickerPage
        title={`Ubah Kategori (${selectedIds.length} transaksi)`}
        categories={pickerCategories}
        selectedCategory=""
        onSelect={(catName, subName) =>
          runBulkAction({ action: "set_category", category: catName, subcategory: subName })
        }
        onBack={() => setBulkPicker(null)}
      />
    );
  }

  if (bulkPicker === "wallet") {
    return (
      <WalletPickerPage
        title={`Pindah Dompet (${selectedIds.length} transaksi)`}
        wallets={pickerWallets}
        selectedWallet=""
        onSelect={(wName) => runBulkAction({ action: "set_wallet", wallet_raw: wName })}
        onBack={() => setBulkPicker(null)}
      />
    );
  }

  return (
    <div className="space-y-4">
      {onTransactionsChanged && transactions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm">
          {!selectMode ? (
            <>
              <span className="text-slate-500">{transactions.length} transaksi</span>
              <button
                type="button"
                onClick={() => {
                  setSelectMode(true);
                  setSelectedIds([]);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span>Pilih Beberapa</span>
              </button>
            </>
          ) : (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) =>
                      prev.length === transactions.length
                        ? []
                        : transactions.map((t) => t.id)
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {selectedIds.length === transactions.length ? "Batal Semua" : "Pilih Semua"}
                </button>
                <span className="font-bold text-teal-700">{selectedIds.length} dipilih</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={bulkBusy || selectedIds.length === 0}
                  onClick={() => openBulkPicker("category")}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  Ubah Kategori
                </button>
                <button
                  type="button"
                  disabled={bulkBusy || selectedIds.length === 0}
                  onClick={() => openBulkPicker("wallet")}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  Pindah Dompet
                </button>
                <button
                  type="button"
                  disabled={bulkBusy || selectedIds.length === 0}
                  onClick={() => setBulkConfirmDelete(true)}
                  className="rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  Hapus
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode(false);
                    setSelectedIds([]);
                  }}
                  className="rounded-lg bg-slate-900 px-2.5 py-1 font-semibold text-white"
                >
                  Selesai
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {groupedByDay.map((group) => {
        const { dayNum, weekday, monthYear } = formatDayHeader(
          group.dayKey,
          dateLocale
        );
        return (
          <section
            key={group.dayKey}
            className="overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm"
          >
            {/* Day Header */}
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-100 px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-teal-700 text-2xl font-black leading-none tracking-tight text-white shadow-sm">
                  {dayNum}
                </span>
                <div className="leading-tight">
                  <div className="text-sm font-extrabold text-slate-900">
                    {weekday}
                  </div>
                  <div className="text-xs font-semibold text-slate-600">
                    {monthYear}
                  </div>
                </div>
              </div>
              <div
                className="text-sm font-extrabold"
                style={{
                  color:
                    group.net > 0
                      ? incomeColor
                      : group.net < 0
                      ? expenseColor
                      : undefined,
                }}
              >
                {formatIDR(group.net)}
              </div>
            </div>

            {/* Transactions inside this Day Card */}
            <div className="divide-y divide-slate-100">
              {group.items.map((t) => {
                const displayAmt =
                  isSingleWallet && t.wallet_effect !== undefined
                    ? t.wallet_effect
                    : t.amount;
                const isTransferAll = t.type === "Transfer" && !isSingleWallet;
                const catStyle = categoryStyles?.[t.category];
                const iconBg = resolveTransactionIconBg(t, categoryStyles, walletStyles);
                const primaryTitle = t.memo?.trim()
                  ? t.memo.trim()
                  : t.subcategory?.trim() || t.category;
                const catDisplay = t.subcategory?.trim() || t.category;
                const showCatInSub =
                  Boolean(t.memo?.trim()) &&
                  t.memo.trim().toLowerCase() !== catDisplay.toLowerCase() &&
                  t.type !== "Transfer";
                const subtitle = isSingleWallet
                  ? `${t.wallet_direction || t.type} · ${t.wallet_raw}`
                  : showCatInSub
                  ? `${t.wallet_raw} · ${catDisplay}`
                  : t.wallet_raw;
                const timePart = t.date_display.includes(",")
                  ? t.date_display.split(",").slice(1).join(",").trim()
                  : t.date_display;
                const amtColor = isTransferAll
                  ? "#0284C7"
                  : displayAmt < 0
                  ? expenseColor
                  : incomeColor;
                const amtText = isTransferAll
                  ? formatIDR(Math.abs(t.amount))
                  : formatIDR(displayAmt);

                const isSelected = selectedIds.includes(t.id);
                return (
                  <div
                    key={t.id}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      selectMode ? toggleSelect(t.id) : onOpenTransaction?.(t)
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (selectMode) toggleSelect(t.id);
                        else onOpenTransaction?.(t);
                      }
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition ${
                      isSelected
                        ? "border-l-4 border-l-teal-500 bg-teal-100/90 pl-3 ring-1 ring-inset ring-teal-500/60 dark:bg-teal-900/50"
                        : "border-l-4 border-l-transparent pl-3 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {selectMode && (
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                            isSelected
                              ? "border-teal-500 bg-teal-600 text-white shadow-sm"
                              : "border-slate-400 bg-transparent text-slate-400"
                          }`}
                        >
                          {isSelected ? (
                            <CheckSquare className="h-4 w-4" />
                          ) : (
                            <Square className="h-3.5 w-3.5 opacity-0" />
                          )}
                        </span>
                      )}
                      <span
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white"
                        style={{ backgroundColor: iconBg }}
                      >
                        {t.type === "Transfer" ? (
                          <ArrowLeftRight className="h-4 w-4" />
                        ) : (
                          <CategoryIcon
                            icon={catStyle?.icon || "tag"}
                            className="h-4 w-4"
                          />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-slate-900">
                            {primaryTitle}
                          </span>
                          {t.has_receipt && (
                            <span
                              title="Ada lampiran foto struk"
                              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700"
                            >
                              <Paperclip className="h-2.5 w-2.5" />
                              Struk
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs text-slate-500">
                          {subtitle}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <div className="text-right">
                        <div
                          className="text-sm font-bold"
                          style={{ color: amtColor }}
                        >
                          {amtText}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {timePart}
                        </div>
                      </div>
                      {onDeleteTransaction && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDeleteTx(t);
                          }}
                          title="Hapus transaksi"
                          aria-label="Hapus transaksi"
                          className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      <ConfirmDialog
        open={bulkConfirmDelete}
        title={`Hapus ${selectedIds.length} transaksi?`}
        description="Semua transaksi terpilih akan dihapus permanen. Tindakan ini tidak dapat dibatalkan."
        confirmLabel="Ya, Hapus Semua"
        cancelLabel="Batal"
        danger
        onConfirm={() => {
          setBulkConfirmDelete(false);
          runBulkAction({ action: "delete" });
        }}
        onCancel={() => setBulkConfirmDelete(false)}
      />
      <ConfirmDialog
        open={pendingDeleteTx !== null}
        title="Hapus transaksi?"
        description={
          pendingDeleteTx
            ? `${pendingDeleteTx.memo?.trim() || pendingDeleteTx.category} · ${formatIDR(
                Math.abs(pendingDeleteTx.amount)
              )}. Tindakan ini tidak dapat dibatalkan.`
            : ""
        }
        confirmLabel="Ya, Hapus"
        cancelLabel="Batal"
        danger
        onConfirm={() => {
          if (pendingDeleteTx && onDeleteTransaction) {
            onDeleteTransaction(pendingDeleteTx.id);
          }
          setPendingDeleteTx(null);
        }}
        onCancel={() => setPendingDeleteTx(null)}
      />
    </div>
  );
};
