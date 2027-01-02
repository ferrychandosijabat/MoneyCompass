import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Coins,
  HandCoins,
  Loader2,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { BottomSheet } from "../components/BottomSheet";
import { ColorPickerPanel } from "../components/ColorPalette";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CurrencyInput } from "../components/CurrencyInput";
import { EmptyState } from "../components/EmptyState";
import { PageLoadingBanner, PageLoadingSkeleton } from "../components/PageLoading";
import { WalletPickerPage } from "../components/WalletPickerPage";
import { WalletIcon } from "../components/WalletVisuals";
import {
  apiFetch,
  DebtItem,
  DebtsSummary,
  fetchWallets,
  formatIDR,
  WalletBalance,
} from "../lib/api";
import { beginGlobalLoading, notifyFeedback } from "../lib/feedback";
import { useFullscreenPage } from "../lib/fullscreen";
import { confirmIfDirty, useFormDraft } from "../lib/useFormDraft";

const DEBT_BADGE: Record<string, string> = {
  ACTIVE: "border-amber-300 bg-amber-100 text-amber-900",
  PARTIAL: "border-sky-300 bg-sky-100 text-sky-900",
  PAID: "border-emerald-300 bg-emerald-100 text-emerald-800",
};

function nowDatePart(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function nowTimePart(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

function formatReadableDate(iso: string): string {
  const clean = (iso || "").slice(0, 10);
  const [y, m, d] = clean.split("-").map(Number);
  if (!y || !m || !d) return clean;
  return new Date(y, m - 1, d).toLocaleDateString("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatTimePart(iso: string): string {
  const raw = (iso || "").trim();
  if (raw.length >= 16) return raw.slice(11, 16);
  return "";
}

function computeSchedulePreview(principal: number, months: number): number[] {
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isInteger(months) || months < 1) {
    return [];
  }
  if (Number.isInteger(principal)) {
    const base = Math.floor(principal / months);
    const rem = principal % months;
    return Array.from({ length: months }, (_, i) => base + (i < rem ? 1 : 0));
  }
  const totalCents = Math.round(principal * 100);
  const baseC = Math.floor(totalCents / months);
  const remC = totalCents % months;
  return Array.from({ length: months }, (_, i) => (baseC + (i < remC ? 1 : 0)) / 100);
}

function formatScheduleSummary(schedule: number[]): string {
  if (!schedule.length) return "";
  const first = schedule[0];
  const last = schedule[schedule.length - 1];
  if (first === last) {
    return `${schedule.length}x @ ${formatIDR(first)}`;
  }
  const extraCount = schedule.filter((x) => x === first).length;
  const restStart = extraCount + 1;
  const firstRange = extraCount === 1 ? "Bln 1" : `Bln 1-${extraCount}`;
  const restRange =
    restStart === schedule.length ? `Bln ${schedule.length}` : `Bln ${restStart}-${schedule.length}`;
  return `${schedule.length}x: ${firstRange} ${formatIDR(first)} · ${restRange} ${formatIDR(last)}`;
}

type DebtView = "list" | "add" | "edit" | "detail" | "repay";

export const Debts: React.FC = () => {
  const [view, setView] = useState<DebtView>("list");
  const [filterType, setFilterType] = useState<"ALL" | "DEBT_OWED" | "RECEIVABLE">("ALL");
  const [items, setItems] = useState<DebtItem[]>([]);
  const [walletList, setWalletList] = useState<WalletBalance[]>([]);
  const [walletPickerOpen, setWalletPickerOpen] = useState(false);
  const [summary, setSummary] = useState<DebtsSummary | null>(null);
  const [selectedDebtId, setSelectedDebtId] = useState<number | null>(null);

  // Scoped draft for Add Debt page
  const {
    draft: debtDraft,
    setField: setDebtField,
    isDirty: debtIsDirty,
    clearDraft: clearDebtDraft,
  } = useFormDraft(
    "mc_draft_debts_create",
    {
      title: "",
      debtType: "DEBT_OWED" as "DEBT_OWED" | "RECEIVABLE",
      counterparty: "",
      principal: "",
      installmentMonths: "",
      datePart: nowDatePart(),
      timePart: nowTimePart(),
      color: "#EA580C",
      donotUseWallet: false,
      dueEnabled: false,
      dueDate: "",
      memo: "",
    },
    ["title", "counterparty", "principal", "installmentMonths", "dueDate", "memo"]
  );

  // Edit Debt page state
  const [editTitle, setEditTitle] = useState("");
  const [editType, setEditType] = useState<"DEBT_OWED" | "RECEIVABLE">("DEBT_OWED");
  const [editCounterparty, setEditCounterparty] = useState("");
  const [editPrincipal, setEditPrincipal] = useState("");
  const [editMonths, setEditMonths] = useState("");
  const [editColor, setEditColor] = useState("#EA580C");
  const [editDonotUseWallet, setEditDonotUseWallet] = useState(false);
  const [editDueEnabled, setEditDueEnabled] = useState(false);
  const [editDueDate, setEditDueDate] = useState("");
  const [editMemo, setEditMemo] = useState("");
  const [editDirty, setEditDirty] = useState(false);

  // Repay page state
  const [payMode, setPayMode] = useState<"ONE_MONTH" | "LUMP_SUM">("ONE_MONTH");
  const [payAmount, setPayAmount] = useState("");
  const [payWallet, setPayWallet] = useState("BCA");
  const [payNote, setPayNote] = useState("");
  const [linkToTx, setLinkToTx] = useState(true);
  const [payDirty, setPayDirty] = useState(false);

  // Increase principal bottom sheet
  const [increaseOpen, setIncreaseOpen] = useState(false);
  const [increaseAddAmt, setIncreaseAddAmt] = useState("");

  const [saving, setSaving] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  useFullscreenPage(view === "add" || view === "edit" || view === "repay" || walletPickerOpen);

  const selectedDebt = useMemo(
    () => items.find((d) => d.id === selectedDebtId) || null,
    [items, selectedDebtId]
  );

  const loadDebts = async (ft = filterType) => {
    setError(null);
    if (items.length === 0) setInitialLoading(true);
    else setRefreshing(true);
    try {
      const q = ft === "ALL" ? "" : `?debt_type=${encodeURIComponent(ft)}`;
      const [res, wals] = await Promise.all([
        apiFetch<{ items: DebtItem[]; summary: DebtsSummary }>(`/api/debts${q}`),
        fetchWallets(true).catch(() => []),
      ]);
      setItems(res.items);
      setSummary(res.summary);
      if (wals.length > 0) {
        setWalletList(wals);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat hutang/piutang.");
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadDebts(filterType);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterType]);

  // Push history entry for subpages and handle Android Back button
  useEffect(() => {
    if (view !== "list" || walletPickerOpen || increaseOpen) {
      try {
        window.history.pushState({ mcDebtSub: true }, "");
      } catch {
        // ignore
      }
    }
  }, [view, walletPickerOpen, increaseOpen]);

  useEffect(() => {
    const onBack = async (e: Event) => {
      if (walletPickerOpen) {
        e.preventDefault();
        setWalletPickerOpen(false);
        return;
      }
      if (increaseOpen) {
        e.preventDefault();
        setIncreaseOpen(false);
        return;
      }
      if (view === "repay") {
        e.preventDefault();
        if (await confirmIfDirty(payDirty)) {
          setPayDirty(false);
          setView("detail");
        }
        return;
      }
      if (view === "edit") {
        e.preventDefault();
        if (await confirmIfDirty(editDirty)) {
          setEditDirty(false);
          setView("detail");
        }
        return;
      }
      if (view === "add") {
        e.preventDefault();
        if (await confirmIfDirty(debtIsDirty)) {
          clearDebtDraft({ datePart: nowDatePart(), timePart: nowTimePart() });
          setView("list");
        }
        return;
      }
      if (view === "detail") {
        e.preventDefault();
        setSelectedDebtId(null);
        setView("list");
      }
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, walletPickerOpen, increaseOpen, payDirty, editDirty, debtIsDirty]);

  const openAddPage = () => {
    setDebtField("datePart", nowDatePart());
    setDebtField("timePart", nowTimePart());
    setView("add");
  };

  const openDetailPage = (d: DebtItem) => {
    setSelectedDebtId(d.id);
    setView("detail");
  };

  const openEditPage = (d: DebtItem) => {
    setSelectedDebtId(d.id);
    setEditTitle(d.title);
    setEditType(d.debt_type);
    setEditCounterparty(d.counterparty || "");
    setEditPrincipal(String(d.principal_amount));
    setEditMonths(d.installment_months ? String(d.installment_months) : "");
    setEditColor(d.color || "#EA580C");
    setEditDonotUseWallet(Boolean(d.donot_use_wallet));
    setEditDueEnabled(Boolean(d.due_date));
    setEditDueDate(d.due_date || "");
    setEditMemo(d.memo || "");
    setEditDirty(false);
    setView("edit");
  };

  const openRepayPage = (d: DebtItem) => {
    setSelectedDebtId(d.id);
    if (d.installment_months && d.next_installment_amount) {
      setPayMode("ONE_MONTH");
      setPayAmount(String(d.next_installment_amount));
      setPayNote(`Cicilan ke-${d.next_installment_index}/${d.installment_months}`);
    } else {
      setPayMode("LUMP_SUM");
      setPayAmount(String(d.remaining_amount));
      setPayNote("");
    }
    const defaultW =
      d.debt_type === "RECEIVABLE"
        ? walletList.find((w) => w.name === "Uang Testing")?.name || walletList[0]?.name || "BCA"
        : walletList[0]?.name || "BCA";
    setPayWallet(defaultW);
    setLinkToTx(!d.donot_use_wallet);
    setPayDirty(false);
    setView("repay");
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const numPrincipal = parseFloat(debtDraft.principal);
    if (!Number.isFinite(numPrincipal) || numPrincipal <= 0) {
      notifyFeedback("error", "Nominal harus lebih besar dari 0.");
      return;
    }
    const parsedMonths = debtDraft.installmentMonths.trim()
      ? parseInt(debtDraft.installmentMonths, 10)
      : null;
    const endLoading = beginGlobalLoading("Menyimpan catatan...");
    setSaving(true);
    try {
      const createdAt = `${debtDraft.datePart || nowDatePart()} ${debtDraft.timePart || nowTimePart()}:00`;
      const res = await apiFetch<{ item: DebtItem }>("/api/debts", {
        method: "POST",
        body: JSON.stringify({
          title: debtDraft.title.trim() || debtDraft.counterparty.trim() || "Hutang / Piutang",
          debt_type: debtDraft.debtType,
          counterparty: debtDraft.counterparty.trim(),
          principal_amount: numPrincipal,
          installment_months: parsedMonths && parsedMonths > 0 ? parsedMonths : null,
          due_date: debtDraft.dueEnabled && debtDraft.dueDate ? debtDraft.dueDate : null,
          memo: debtDraft.memo.trim(),
          color: debtDraft.color || "#EA580C",
          donot_use_wallet: debtDraft.donotUseWallet,
          created_at: createdAt,
        }),
      });
      clearDebtDraft({ datePart: nowDatePart(), timePart: nowTimePart() });
      notifyFeedback("success", "Catatan hutang/piutang berhasil ditambahkan.");
      await loadDebts(filterType);
      setSelectedDebtId(res.item.id);
      setView("detail");
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal menyimpan catatan."
      );
    } finally {
      endLoading();
      setSaving(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDebt) return;
    const numPrincipal = parseFloat(editPrincipal);
    if (!Number.isFinite(numPrincipal) || numPrincipal <= 0) {
      notifyFeedback("error", "Nominal harus lebih besar dari 0.");
      return;
    }
    const parsedMonths = editMonths.trim() ? parseInt(editMonths, 10) : null;
    const endLoading = beginGlobalLoading("Memperbarui catatan...");
    setSaving(true);
    try {
      await apiFetch(`/api/debts/${selectedDebt.id}`, {
        method: "PUT",
        body: JSON.stringify({
          title: editTitle.trim(),
          debt_type: editType,
          counterparty: editCounterparty.trim(),
          principal_amount: numPrincipal,
          installment_months: parsedMonths && parsedMonths > 0 ? parsedMonths : null,
          clear_installment_months: !parsedMonths || parsedMonths <= 0,
          due_date: editDueEnabled && editDueDate ? editDueDate : null,
          memo: editMemo.trim(),
          color: editColor || "#EA580C",
          donot_use_wallet: editDonotUseWallet,
        }),
      });
      setEditDirty(false);
      notifyFeedback("success", "Catatan berhasil diperbarui.");
      await loadDebts(filterType);
      setView("detail");
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal memperbarui catatan."
      );
    } finally {
      endLoading();
      setSaving(false);
    }
  };

  const handleIncreasePrincipal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDebt) return;
    const addVal = parseFloat(increaseAddAmt);
    if (!Number.isFinite(addVal) || addVal <= 0) {
      notifyFeedback("error", "Nominal tambahan harus lebih besar dari 0.");
      return;
    }
    const endLoading = beginGlobalLoading("Menambah pokok...");
    setSaving(true);
    try {
      await apiFetch(`/api/debts/${selectedDebt.id}`, {
        method: "PUT",
        body: JSON.stringify({
          principal_amount: selectedDebt.principal_amount + addVal,
        }),
      });
      setIncreaseOpen(false);
      setIncreaseAddAmt("");
      notifyFeedback("success", `Pokok bertambah ${formatIDR(addVal)}.`);
      await loadDebts(filterType);
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal menambah pokok."
      );
    } finally {
      endLoading();
      setSaving(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDebt) return;
    const amt = parseFloat(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notifyFeedback("error", "Nominal bayar harus lebih besar dari 0.");
      return;
    }
    const endLoading = beginGlobalLoading("Menyimpan pembayaran...");
    setSaving(true);
    try {
      const res = await apiFetch<{ debt: DebtItem; transaction_id: number | null }>(
        `/api/debts/${selectedDebt.id}/payments`,
        {
          method: "POST",
          body: JSON.stringify({
            amount: amt,
            wallet: payWallet,
            note: payNote.trim(),
            link_to_transactions: linkToTx,
          }),
        }
      );
      notifyFeedback(
        "success",
        `Pembayaran tercatat. Sisa: ${formatIDR(res.debt.remaining_amount)}` +
          (res.transaction_id ? ` (Transaksi #${res.transaction_id})` : "")
      );
      setPayDirty(false);
      await loadDebts(filterType);
      setView("detail");
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal mencatat pembayaran."
      );
    } finally {
      endLoading();
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (pendingDeleteId === null) return;
    const id = pendingDeleteId;
    setPendingDeleteId(null);
    const endLoading = beginGlobalLoading("Menghapus catatan...");
    try {
      await apiFetch(`/api/debts/${id}`, { method: "DELETE" });
      notifyFeedback("success", "Catatan hutang/piutang dihapus.");
      if (selectedDebtId === id) {
        setSelectedDebtId(null);
        setView("list");
      }
      await loadDebts(filterType);
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal menghapus catatan."
      );
    } finally {
      endLoading();
    }
  };

  /* ------------------------ Subpage: Wallet Picker ------------------------ */
  if (walletPickerOpen) {
    return (
      <WalletPickerPage
        title="Pilih Dompet"
        wallets={walletList}
        selectedWallet={payWallet}
        onSelect={(wName) => {
          setPayWallet(wName);
          setPayDirty(true);
          setWalletPickerOpen(false);
        }}
        onBack={() => setWalletPickerOpen(false)}
      />
    );
  }

  /* ------------------------ Subpage: Add / Edit Debt ------------------------ */
  if (view === "add" || (view === "edit" && selectedDebt)) {
    const isEdit = view === "edit";
    const curType = isEdit ? editType : debtDraft.debtType;
    const curCounterparty = isEdit ? editCounterparty : debtDraft.counterparty;
    const curPrincipal = isEdit ? editPrincipal : debtDraft.principal;
    const curTitle = isEdit ? editTitle : debtDraft.title;
    const curMonths = isEdit ? editMonths : debtDraft.installmentMonths;
    const curColor = isEdit ? editColor : debtDraft.color;
    const curDonotUseWallet = isEdit ? editDonotUseWallet : debtDraft.donotUseWallet;
    const curDueEnabled = isEdit ? editDueEnabled : debtDraft.dueEnabled;
    const curDueDate = isEdit ? editDueDate : debtDraft.dueDate;
    const curMemo = isEdit ? editMemo : debtDraft.memo;

    const previewSched = computeSchedulePreview(
      parseFloat(curPrincipal),
      parseInt(curMonths, 10)
    );

    const handleBackFromForm = async () => {
      if (isEdit) {
        if (await confirmIfDirty(editDirty)) {
          setEditDirty(false);
          setView("detail");
        }
      } else {
        if (await confirmIfDirty(debtIsDirty)) {
          clearDebtDraft({ datePart: nowDatePart(), timePart: nowTimePart() });
          setView("list");
        }
      }
    };

    return (
      <form
        onSubmit={isEdit ? handleUpdate : handleCreate}
        className="mx-auto max-w-xl space-y-4 pb-8"
      >
        {/* Top App Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleBackFromForm}
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-100"
              aria-label="Kembali"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h2 className="text-base font-bold text-slate-900">
              {isEdit ? "Edit Hutang / Piutang" : "Tambah Hutang / Piutang"}
            </h2>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-teal-800 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Simpan
          </button>
        </div>

        {/* Segmented Toggle: Saya Pinjam vs Saya Pinjamkan */}
        <div className="grid grid-cols-2 rounded-full border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              if (isEdit) {
                setEditType("DEBT_OWED");
                setEditDirty(true);
              } else {
                setDebtField("debtType", "DEBT_OWED");
              }
            }}
            className={`rounded-full py-2 text-xs font-bold transition ${
              curType === "DEBT_OWED"
                ? "bg-teal-700 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Saya Pinjam (Hutang)
          </button>
          <button
            type="button"
            onClick={() => {
              if (isEdit) {
                setEditType("RECEIVABLE");
                setEditDirty(true);
              } else {
                setDebtField("debtType", "RECEIVABLE");
              }
            }}
            className={`rounded-full py-2 text-xs font-bold transition ${
              curType === "RECEIVABLE"
                ? "bg-teal-700 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Saya Pinjamkan (Piutang)
          </button>
        </div>

        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Nama / Organisasi
            </label>
            <input
              value={curCounterparty}
              onChange={(e) => {
                if (isEdit) {
                  setEditCounterparty(e.target.value);
                  setEditDirty(true);
                } else {
                  setDebtField("counterparty", e.target.value);
                }
              }}
              placeholder={
                curType === "DEBT_OWED"
                  ? "Pinjam dari siapa? (mis. ShopeePayLater)"
                  : "Pinjamkan ke siapa? (mis. Kantor / Teman)"
              }
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Nominal (IDR)
            </label>
            <CurrencyInput
              value={curPrincipal}
              onValueChange={(raw) => {
                if (isEdit) {
                  setEditPrincipal(raw);
                  setEditDirty(true);
                } else {
                  setDebtField("principal", raw);
                }
              }}
              placeholder="0"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Deskripsi / Item
            </label>
            <input
              value={curTitle}
              onChange={(e) => {
                if (isEdit) {
                  setEditTitle(e.target.value);
                  setEditDirty(true);
                } else {
                  setDebtField("title", e.target.value);
                }
              }}
              placeholder="Untuk keperluan apa? (mis. Omron Tensimeter)"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Tenor Cicilan (Bulan, opsional)
            </label>
            <input
              type="number"
              min="1"
              max="120"
              value={curMonths}
              onChange={(e) => {
                if (isEdit) {
                  setEditMonths(e.target.value);
                  setEditDirty(true);
                } else {
                  setDebtField("installmentMonths", e.target.value);
                }
              }}
              placeholder="Kosongkan jika bukan cicilan (mis. 6)"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            />
            {previewSched.length > 0 && (
              <p className="mt-1 text-xs font-medium text-teal-700">
                {formatScheduleSummary(previewSched)}
              </p>
            )}
          </div>

          {!isEdit && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tanggal
                </label>
                <input
                  type="date"
                  value={debtDraft.datePart}
                  onChange={(e) => setDebtField("datePart", e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Waktu
                </label>
                <input
                  type="time"
                  value={debtDraft.timePart}
                  onChange={(e) => setDebtField("timePart", e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <ColorPickerPanel
            label="Warna Penanda"
            value={curColor}
            onChange={(hex) => {
              if (isEdit) {
                setEditColor(hex);
                setEditDirty(true);
              } else {
                setDebtField("color", hex);
              }
            }}
          />

          <div className="space-y-2.5 border-t border-slate-200 pt-3">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="text-sm font-medium text-slate-800">
                Tanpa Dompet (jangan hubungkan ke dompet)
              </span>
              <input
                type="checkbox"
                checked={curDonotUseWallet}
                onChange={(e) => {
                  if (isEdit) {
                    setEditDonotUseWallet(e.target.checked);
                    setEditDirty(true);
                  } else {
                    setDebtField("donotUseWallet", e.target.checked);
                  }
                }}
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="text-sm font-medium text-slate-800">
                Atur Jatuh Tempo
              </span>
              <input
                type="checkbox"
                checked={curDueEnabled}
                onChange={(e) => {
                  if (isEdit) {
                    setEditDueEnabled(e.target.checked);
                    setEditDirty(true);
                  } else {
                    setDebtField("dueEnabled", e.target.checked);
                  }
                }}
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
            </label>

            {curDueEnabled && (
              <input
                type="date"
                value={curDueDate}
                onChange={(e) => {
                  if (isEdit) {
                    setEditDueDate(e.target.value);
                    setEditDirty(true);
                  } else {
                    setDebtField("dueDate", e.target.value);
                  }
                }}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Catatan (opsional)
            </label>
            <textarea
              rows={2}
              value={curMemo}
              onChange={(e) => {
                if (isEdit) {
                  setEditMemo(e.target.value);
                  setEditDirty(true);
                } else {
                  setDebtField("memo", e.target.value);
                }
              }}
              placeholder="Catatan tambahan..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
            />
          </div>
        </div>
      </form>
    );
  }

  /* ------------------------ Subpage: Repay / Pay Installment ------------------------ */
  if (view === "repay" && selectedDebt) {
    const walletObj = walletList.find((w) => w.name === payWallet);
    return (
      <form
        onSubmit={handleRecordPayment}
        className="mx-auto max-w-xl space-y-4 pb-8"
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                if (await confirmIfDirty(payDirty)) {
                  setPayDirty(false);
                  setView("detail");
                }
              }}
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-100"
              aria-label="Kembali"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h2 className="text-base font-bold text-slate-900">
              Bayar / Cicil: {selectedDebt.title}
            </h2>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-teal-800 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Simpan
          </button>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>Sisa tagihan</span>
            <span className="text-base font-extrabold text-slate-900">
              {formatIDR(selectedDebt.remaining_amount)}
            </span>
          </div>

          {selectedDebt.installment_months &&
            selectedDebt.installment_months > 0 &&
            selectedDebt.next_installment_amount && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPayMode("ONE_MONTH");
                      setPayAmount(String(selectedDebt.next_installment_amount));
                      setPayNote(
                        `Cicilan ke-${selectedDebt.next_installment_index}/${selectedDebt.installment_months}`
                      );
                      setPayDirty(true);
                    }}
                    className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                      payMode === "ONE_MONTH"
                        ? "border-teal-700 bg-teal-700 text-white"
                        : "border-slate-300 bg-slate-50 text-slate-700"
                    }`}
                  >
                    <div>1 Bulan (Bln ke-{selectedDebt.next_installment_index})</div>
                    <div className="mt-0.5 font-extrabold">
                      {formatIDR(selectedDebt.next_installment_amount)}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPayMode("LUMP_SUM");
                      setPayAmount(String(selectedDebt.remaining_amount));
                      setPayNote("Pelunasan");
                      setPayDirty(true);
                    }}
                    className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                      payMode === "LUMP_SUM"
                        ? "border-teal-700 bg-teal-700 text-white"
                        : "border-slate-300 bg-slate-50 text-slate-700"
                    }`}
                  >
                    <div>Bayar Sekaligus</div>
                    <div className="mt-0.5 font-extrabold">
                      {formatIDR(selectedDebt.remaining_amount)}
                    </div>
                  </button>
                </div>
                {selectedDebt.installment_schedule &&
                  selectedDebt.installment_schedule.length > 0 && (
                    <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-600">
                      Skema: {formatScheduleSummary(selectedDebt.installment_schedule)}
                    </div>
                  )}
              </div>
            )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Nominal Bayar (IDR)
            </label>
            <CurrencyInput
              value={payAmount}
              onValueChange={(raw) => {
                setPayAmount(raw);
                setPayDirty(true);
              }}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Dompet
            </label>
            <button
              type="button"
              onClick={() => setWalletPickerOpen(true)}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-left text-sm hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-2.5 truncate font-semibold text-slate-900">
                <span
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white"
                  style={{ backgroundColor: walletObj?.color || "#0F766E" }}
                >
                  <WalletIcon icon={walletObj?.icon || "wallet"} className="h-3.5 w-3.5" />
                </span>
                <span className="truncate">{payWallet}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Catatan
            </label>
            <input
              value={payNote}
              onChange={(e) => {
                setPayNote(e.target.value);
                setPayDirty(true);
              }}
              placeholder="Cicilan #1 / Pelunasan"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            />
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 pt-1 text-xs font-semibold text-slate-800">
            <input
              type="checkbox"
              checked={linkToTx}
              onChange={(e) => setLinkToTx(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-700"
            />
            Link ke Transaksi (
            {selectedDebt.debt_type === "DEBT_OWED"
              ? "Buat Expense di dompet"
              : "Buat Income di dompet"}
            )
          </label>
        </div>
      </form>
    );
  }

  /* ------------------------ Subpage: Debt Details (Ref Image 3) ------------------------ */
  if (view === "detail" && selectedDebt) {
    const d = selectedDebt;
    const dotColor = d.color || "#EA580C";
    return (
      <div className="mx-auto max-w-xl space-y-5 pb-8">
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedDebtId(null);
                setView("list");
              }}
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-100"
              aria-label="Kembali"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h2 className="text-base font-bold text-slate-900">Detail Hutang / Piutang</h2>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openEditPage(d)}
              className="rounded-lg border border-slate-300 bg-white p-2 text-slate-700 hover:bg-slate-100"
              title="Edit"
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setPendingDeleteId(d.id)}
              className="rounded-lg border border-red-200 bg-red-50 p-2 text-red-700 hover:bg-red-100"
              title="Hapus"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary Card */}
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div>
            <div className="flex items-center gap-2.5">
              <span
                className="h-3.5 w-3.5 shrink-0 rounded-full"
                style={{ backgroundColor: dotColor }}
              />
              <h3 className="text-xl font-extrabold text-slate-900">
                {d.counterparty || d.title}
              </h3>
            </div>
            {d.counterparty && (
              <p className="mt-0.5 pl-6 text-sm text-slate-500">{d.title}</p>
            )}
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{d.debt_type === "DEBT_OWED" ? "Saya Pinjam" : "Saya Pinjamkan"}</span>
              <span>·</span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                  DEBT_BADGE[d.status]
                }`}
              >
                {d.status}
              </span>
            </div>
            <div className="text-xs font-medium text-slate-500">
              {d.debt_type === "DEBT_OWED" ? "Sisa yang harus dibayar" : "Sisa piutang"}
            </div>
            <div className="text-3xl font-black text-slate-900">
              {formatIDR(d.remaining_amount)}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 border-t border-slate-100 pt-3">
            <div>
              <div className="text-xs text-slate-500">Total</div>
              <div className="text-base font-bold text-slate-900">
                {formatIDR(d.principal_amount)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Terbayar</div>
              <div className="text-base font-bold text-slate-900">
                {formatIDR(d.paid_amount)}
              </div>
            </div>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full transition-all"
              style={{ width: `${d.progress_pct}%`, backgroundColor: dotColor }}
            />
          </div>

          {d.installment_schedule && d.installment_schedule.length > 0 && (
            <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs font-medium text-teal-700">
              {formatScheduleSummary(d.installment_schedule)}
              {d.next_installment_index && d.next_installment_amount ? (
                <span>
                  {" "}
                  · Berikutnya Bln {d.next_installment_index}:{" "}
                  <strong>{formatIDR(d.next_installment_amount)}</strong>
                </span>
              ) : null}
            </div>
          )}

          {d.status !== "PAID" && (
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setIncreaseAddAmt("");
                  setIncreaseOpen(true);
                }}
                className="rounded-full border border-slate-300 bg-slate-100 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-200"
              >
                Tambah Pokok
              </button>
              <button
                type="button"
                onClick={() => openRepayPage(d)}
                className="rounded-full bg-teal-700 py-2.5 text-xs font-bold text-white hover:bg-teal-800"
              >
                Bayar / Cicil
              </button>
            </div>
          )}
        </div>

        {/* Payment History */}
        <div className="space-y-3">
          <h4 className="px-1 text-xs font-bold uppercase tracking-wide text-slate-500">
            Riwayat Pembayaran ({d.payments.length})
          </h4>
          {d.payments.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700">
                  <HandCoins className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">
                    {p.note?.trim() || "Pembayaran"}
                  </div>
                  <div className="text-xs text-slate-500">
                    {p.wallet} · {formatReadableDate(p.paid_at)}
                  </div>
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-sm font-bold text-red-600">
                  -{formatIDR(p.amount)}
                </div>
                <div className="text-[11px] text-slate-500">
                  {formatTimePart(p.paid_at)}
                </div>
              </div>
            </div>
          ))}

          {/* Initial Creation Record */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700">
                <Coins className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-slate-900">{d.title}</div>
                <div className="text-xs text-slate-500">
                  {formatReadableDate(d.created_at)}
                </div>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-sm font-bold text-sky-600">
                {formatIDR(d.principal_amount)}
              </div>
              <div className="text-[11px] text-slate-500">
                {formatTimePart(d.created_at)}
              </div>
            </div>
          </div>
        </div>

        {/* Increase Principal BottomSheet */}
        <BottomSheet open={increaseOpen} onClose={() => setIncreaseOpen(false)}>
          <form onSubmit={handleIncreasePrincipal} className="space-y-3 px-4 pb-5 pt-2">
            <h3 className="text-sm font-bold text-slate-900">
              Tambah Pokok ({d.title})
            </h3>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Nominal Tambahan (IDR)
              </label>
              <CurrencyInput
                value={increaseAddAmt}
                onValueChange={setIncreaseAddAmt}
                placeholder="Mis. 50.000"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold"
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIncreaseOpen(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800"
              >
                Simpan
              </button>
            </div>
          </form>
        </BottomSheet>

        <ConfirmDialog
          open={pendingDeleteId !== null}
          title="Hapus Catatan Hutang/Piutang?"
          description="Catatan dan riwayat pembayarannya akan dihapus permanen. Lanjutkan?"
          confirmLabel="Hapus"
          danger
          onConfirm={confirmDelete}
          onCancel={() => setPendingDeleteId(null)}
        />
      </div>
    );
  }

  /* ------------------------ Main View: Debts List (Ref Image 1) ------------------------ */
  return (
    <div className="space-y-5">
      {/* Header & Summary */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Hutang &amp; Cicilan ({items.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={openAddPage}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800"
          >
            <Plus className="h-4 w-4" />
            Tambah Debt
          </button>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {(
            [
              ["ALL", "Semua"],
              ["DEBT_OWED", "Saya Pinjam"],
              ["RECEIVABLE", "Saya Pinjamkan"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setFilterType(k)}
              className={`whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold ${
                filterType === k
                  ? "border-teal-700 bg-teal-700 text-white"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {summary && (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-semibold text-slate-600">Sisa Hutang</div>
              <div className="mt-1 text-lg font-bold text-red-700">
                {formatIDR(summary.total_debt_owed_remaining)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-semibold text-slate-600">Sisa Piutang</div>
              <div className="mt-1 text-lg font-bold text-emerald-700">
                {formatIDR(summary.total_receivable_remaining)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-semibold text-slate-600">Posisi Bersih</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {formatIDR(summary.net_debt_position, true)}
              </div>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {error}
        </div>
      )}

      {/* Clean Debt List (Reference Image 1) */}
      {refreshing && items.length > 0 && (
        <PageLoadingBanner label="Memperbarui hutang & cicilan..." />
      )}
      {initialLoading && items.length === 0 ? (
        <PageLoadingSkeleton label="Memuat hutang & cicilan..." count={3} variant="list" />
      ) : (
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {items.length === 0 ? (
          <EmptyState
            className="rounded-none border-0 shadow-none"
            icon={<HandCoins className="h-7 w-7" />}
            title="Belum Ada Hutang atau Piutang"
            description="Catat pinjaman, cicilan, atau cash advance untuk akun ini agar sisa pembayaran selalu terpantau."
            actionLabel="Tambah Debt"
            onAction={openAddPage}
          />
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((d) => {
              const dotColor = d.color || "#EA580C";
              const primaryLabel = d.counterparty?.trim() || d.title;
              const subLabel = d.counterparty?.trim() ? d.title : "";
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => openDetailPage(d)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-slate-50"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className="mt-1.5 h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-bold text-slate-900">
                        {primaryLabel}
                      </div>
                      {(subLabel || d.installment_months) && (
                        <div className="truncate text-xs text-slate-500">
                          {subLabel}
                          {subLabel && d.installment_months ? " · " : ""}
                          {d.installment_months ? `${d.installment_months}x cicilan` : ""}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-sm font-bold text-slate-900">
                      {formatIDR(d.remaining_amount)}
                    </div>
                    <div className="text-[11px] font-medium text-slate-500">
                      {d.status === "PAID"
                        ? "Lunas"
                        : d.debt_type === "DEBT_OWED"
                        ? "Anda berhutang"
                        : "Piutang"}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
        <button
          type="button"
          onClick={openAddPage}
          className="flex w-full items-center gap-2 border-t border-slate-100 px-4 py-3.5 text-sm font-semibold text-teal-700 hover:bg-slate-50"
        >
          <Plus className="h-4 w-4" />
          <span>Tambah Debt</span>
        </button>
      </div>
      )}
    </div>
  );
};
