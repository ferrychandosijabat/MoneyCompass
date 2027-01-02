import React, { useEffect, useState } from "react";
import { ArrowLeft, Bell, BellRing, CheckCircle2, ChevronRight, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { CategoryPickerPage } from "../components/CategoryPickerPage";
import { CategoryIcon } from "../components/CategoryVisuals";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CurrencyInput } from "../components/CurrencyInput";
import { EmptyState } from "../components/EmptyState";
import { OptionSelect } from "../components/OptionSelect";
import { PageLoadingBanner, PageLoadingSkeleton } from "../components/PageLoading";
import { WalletPickerPage } from "../components/WalletPickerPage";
import { WalletIcon } from "../components/WalletVisuals";
import {
  apiFetch,
  CategoryDetail,
  fetchCategoryDetails,
  fetchWallets,
  formatIDR,
  RecurringBill,
  WalletBalance,
} from "../lib/api";
import { notifyFeedback } from "../lib/feedback";
import { useFullscreenPage } from "../lib/fullscreen";
import { formatNowIsoLocal } from "../lib/formatters";
import { useFormDraft } from "../lib/useFormDraft";

const BILL_BADGE: Record<string, string> = {
  OVERDUE: "border-red-300 bg-red-100 text-red-800",
  "DUE TODAY": "border-amber-300 bg-amber-100 text-amber-900",
  UPCOMING: "border-teal-300 bg-teal-100 text-teal-900",
  SCHEDULED: "border-slate-300 bg-slate-100 text-slate-700",
};

const FALLBACK_CATEGORIES = [
  "Kos",
  "IndiHome",
  "Listrik",
  "YouTube Premium",
  "Pulsa/Kuota",
  "Makan",
  "Transportasi",
  "Others",
];

interface BillsMonthlySummary {
  month_key: string;
  total_bills_amount: number;
  total_bills_count: number;
  paid_this_month_amount: number;
  paid_this_month_count: number;
  unpaid_this_month_amount: number;
  unpaid_this_month_count: number;
  paid_bill_ids: number[];
  paid_at_by_bill_id?: Record<string, string>;
}

function getTodayIsoLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export const RecurringBills: React.FC = () => {
  const [bills, setBills] = useState<RecurringBill[]>([]);
  const [summary, setSummary] = useState<BillsMonthlySummary | null>(null);
  const [summaryIncome, setSummaryIncome] = useState<BillsMonthlySummary | null>(null);
  const [activeTab, setActiveTab] = useState<"EXPENSE" | "INCOME">("EXPENSE");
  const [categories, setCategories] = useState<string[]>(FALLBACK_CATEGORIES);
  const [catDetails, setCatDetails] = useState<CategoryDetail[]>([]);
  const [walletList, setWalletList] = useState<WalletBalance[]>([]);
  const [pickerView, setPickerView] = useState<null | "category" | "wallet">(null);
  const [showAddPage, setShowAddPage] = useState(false);
  const [editingBillId, setEditingBillId] = useState<number | null>(null);
  const [futurePreview, setFuturePreview] = useState(true);
  const [billActive, setBillActive] = useState(true);
  const [pendingDeleteBill, setPendingDeleteBill] = useState<RecurringBill | null>(null);
  const {
    draft: billDraft,
    setField: setBillField,
    isDirty: billIsDirty,
    clearDraft: clearBillDraft,
    confirmAndDiscard: confirmDiscardBill,
  } = useFormDraft(
    "mc_draft_bills_form_v2",
    {
      title: "",
      category: "",
      subcategory: "",
      billType: "EXPENSE" as "EXPENSE" | "INCOME",
      wallet: "",
      amount: "",
      frequency: "MONTHLY" as "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY",
      dueDay: "",
      nextDue: getTodayIsoLocal(),
      remindDays: "3",
    },
    ["title", "category", "amount", "dueDay", "nextDue"]
  );
  const title = billDraft.title;
  const category = billDraft.category;
  const subcategory = billDraft.subcategory || "";
  const billType: "EXPENSE" | "INCOME" = billDraft.billType === "INCOME" ? "INCOME" : "EXPENSE";
  const wallet = billDraft.wallet;
  const amount = billDraft.amount;
  const frequency = billDraft.frequency;
  const dueDay = billDraft.dueDay;
  const nextDue = billDraft.nextDue;
  const remindDays = billDraft.remindDays;
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  useFullscreenPage(showAddPage || pickerView !== null);

  const loadBills = async () => {
    setError(null);
    if (bills.length === 0) setInitialLoading(true);
    else setRefreshing(true);
    const activeMonth = getTodayIsoLocal().slice(0, 7);
    try {
      const [res, wals, cRes] = await Promise.all([
        apiFetch<{
          items: RecurringBill[];
          summary?: BillsMonthlySummary;
          summary_income?: BillsMonthlySummary;
          categories?: string[];
        }>(`/api/bills?month=${encodeURIComponent(activeMonth)}`),
        fetchWallets(true).catch(() => []),
        fetchCategoryDetails("Semua").catch(() => ({ details: [] as CategoryDetail[] })),
      ]);
      setBills(res.items);
      if (res.summary) setSummary(res.summary);
      if (res.summary_income) setSummaryIncome(res.summary_income);
      if (wals.length > 0) {
        setWalletList(wals);
      }
      if (cRes.details && cRes.details.length > 0) {
        setCatDetails(cRes.details);
      }
      if (res.categories && res.categories.length > 0) {
        setCategories(res.categories);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat tagihan.");
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadBills();
  }, []);

  useEffect(() => {
    if (!showAddPage) return;
    const onBack = (e: Event) => {
      if (pickerView) return;
      e.preventDefault();
      setShowAddPage(false);
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
  }, [showAddPage, pickerView]);

  const openCreateBill = () => {
    setEditingBillId(null);
    clearBillDraft({
      title: "",
      category: "",
      subcategory: "",
      billType: activeTab,
      wallet: walletList[0]?.name || "",
      amount: "",
      frequency: activeTab === "INCOME" ? "DAILY" : "MONTHLY",
      dueDay: "",
      nextDue: getTodayIsoLocal(),
      remindDays: "3",
    });
    setFuturePreview(true);
    setBillActive(true);
    setError(null);
    setShowAddPage(true);
  };

  const openEditBill = (bill: RecurringBill) => {
    setEditingBillId(bill.id);
    setBillField("title", bill.title);
    setBillField("category", bill.category);
    setBillField("subcategory", bill.subcategory || "");
    setBillField("billType", bill.bill_type === "INCOME" ? "INCOME" : "EXPENSE");
    setBillField("wallet", bill.wallet);
    setBillField("amount", String(bill.amount));
    setBillField("frequency", bill.frequency);
    setBillField("dueDay", String(bill.due_day));
    setBillField("nextDue", bill.next_due_date);
    setBillField("remindDays", String(bill.auto_remind_days));
    setFuturePreview(bill.future_preview_enabled !== false);
    setBillActive(bill.is_active !== false);
    setError(null);
    setShowAddPage(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    if (!title.trim()) {
      setError("Nama tagihan wajib diisi.");
      return;
    }
    if (!category) {
      setError("Kategori wajib dipilih.");
      return;
    }
    if (!wallet) {
      setError("Dompet default wajib dipilih.");
      return;
    }
    const parsedAmt = parseFloat(amount);
    if (!parsedAmt || parsedAmt <= 0) {
      setError("Estimasi nominal harus lebih dari 0.");
      return;
    }
    const resolvedCat =
      category === "__UNLISTED__" || !categories.includes(category) ? "Others" : category;
    const payload = {
      title: title.trim(),
      category: resolvedCat,
      subcategory,
      bill_type: billType,
      wallet,
      amount: parsedAmt,
      frequency,
      due_day: parseInt(dueDay, 10) || parseInt(nextDue.slice(8, 10), 10) || 1,
      next_due_date: nextDue,
      auto_remind_days: parseInt(remindDays, 10) || 3,
      is_active: billActive,
      future_preview_enabled: futurePreview,
    };
    try {
      if (editingBillId !== null) {
        await apiFetch(`/api/bills/${editingBillId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        notifyFeedback("success", `Tagihan "${title}" diperbarui.`);
      } else {
        await apiFetch("/api/bills", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        notifyFeedback("success", `Tagihan "${title}" berhasil ditambahkan.`);
      }
      clearBillDraft({
        title: "",
        category: "",
        subcategory: "",
        wallet: walletList[0]?.name || "",
        amount: "",
        frequency: "MONTHLY",
        dueDay: "",
        nextDue: getTodayIsoLocal(),
        remindDays: "3",
      });
      setEditingBillId(null);
      setShowAddPage(false);
      await loadBills();
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menyimpan tagihan.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleOneTapPay = async (bill: RecurringBill) => {
    setError(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ bill: RecurringBill; transaction_id: number }>(
        `/api/bills/${bill.id}/pay`,
        {
          method: "POST",
          body: JSON.stringify({ paid_at: formatNowIsoLocal() }),
        }
      );
      const isInc = bill.bill_type === "INCOME";
      const okMsg = `${isInc ? "Income" : "Tagihan"} "${bill.title}" dicatat. Jadwal berikutnya: ${res.bill.next_due_date}`;
      setMsg(okMsg);
      notifyFeedback("success", okMsg);
      await loadBills();
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal mencatat pembayaran tagihan.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleDelete = async (billId: number) => {
    try {
      await apiFetch(`/api/bills/${billId}`, { method: "DELETE" });
      notifyFeedback("success", "Tagihan berhasil dihapus.");
      await loadBills();
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menghapus tagihan.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const triggerLocalNotification = async () => {
    if (!("Notification" in window)) {
      const m = "Browser ini tidak mendukung notifikasi web lokal.";
      setError(m);
      notifyFeedback("error", m);
      return;
    }
    try {
      let perm = Notification.permission;
      if (perm === "default") {
        perm = await Notification.requestPermission();
      }
      if (perm !== "granted") {
        const m = "Izin notifikasi ditolak browser. Aktifkan izin notifikasi di pengaturan situs.";
        setError(m);
        notifyFeedback("error", m);
        return;
      }
      const dueCount = bills.filter(
        (b) => b.is_active !== false && b.days_until_due <= b.auto_remind_days
      ).length;
      const bodyText =
        dueCount > 0
          ? `Ada ${dueCount} tagihan mendekati atau melewati jatuh tempo.`
          : "Semua tagihan rutin aman terjadwal.";
      const notifOptions: NotificationOptions = {
        body: bodyText,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "mc-recurring-reminder",
      };

      // Android Chrome & installed PWAs require ServiceWorkerRegistration.showNotification()
      let shown = false;
      if ("serviceWorker" in navigator) {
        try {
          const reg = await navigator.serviceWorker.ready;
          if (reg && typeof reg.showNotification === "function") {
            await reg.showNotification("Money Compass · Tagihan Rutin", notifOptions);
            shown = true;
          }
        } catch {
          // fallback below
        }
      }
      if (!shown) {
        new Notification("Money Compass · Tagihan Rutin", notifOptions);
      }
      notifyFeedback("success", "Notifikasi pengingat dikirim.");
    } catch (e) {
      const m =
        e instanceof Error
          ? `Gagal mengirim notifikasi: ${e.message}`
          : "Gagal mengirim notifikasi.";
      setError(m);
      notifyFeedback("error", m);
    }
  };

  if (pickerView === "category") {
    return (
      <CategoryPickerPage
        title="Pilih Kategori"
        categories={catDetails}
        selectedCategory={category}
        selectedSubcategory={subcategory}
        initialTab={billType}
        allowSubcategories
        onSelect={(catName, subName) => {
          setBillField("category", catName);
          setBillField("subcategory", subName);
          setPickerView(null);
        }}
        onBack={() => setPickerView(null)}
      />
    );
  }

  if (pickerView === "wallet") {
    return (
      <WalletPickerPage
        title="Pilih Dompet"
        wallets={walletList}
        selectedWallet={wallet}
        onSelect={(wName) => {
          setBillField("wallet", wName);
          setPickerView(null);
        }}
        onBack={() => setPickerView(null)}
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
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <h2 className="text-base font-bold text-slate-900">
            {editingBillId !== null
              ? billType === "INCOME"
                ? "Edit Recurring Income"
                : "Edit Tagihan Rutin"
              : billType === "INCOME"
              ? "Tambah Recurring Income"
              : "Tambah Tagihan Rutin"}
          </h2>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setBillField("billType", "EXPENSE");
                setBillField("category", "");
                setBillField("subcategory", "");
              }}
              className={`rounded-lg py-1.5 font-semibold transition ${
                billType === "EXPENSE"
                  ? "bg-red-700 text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Bills (Expense)
            </button>
            <button
              type="button"
              onClick={() => {
                setBillField("billType", "INCOME");
                setBillField("category", "");
                setBillField("subcategory", "");
              }}
              className={`rounded-lg py-1.5 font-semibold transition ${
                billType === "INCOME"
                  ? "bg-emerald-700 text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Income
            </button>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Nama Tagihan</label>
            <input
              value={title}
              maxLength={50}
              onChange={(e) => setBillField("title", e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Kategori</label>
            <button
              type="button"
              onClick={() => setPickerView("category")}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-2 truncate font-medium text-slate-900">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                  style={{
                    backgroundColor:
                      catDetails.find((c) => c.name === category)?.color || "#0F766E",
                  }}
                >
                  <CategoryIcon
                    icon={catDetails.find((c) => c.name === category)?.icon || "tag"}
                    className="h-3 w-3"
                  />
                </span>
                <span className="truncate">
                  {!category
                    ? "Pilih kategori"
                    : category === "__UNLISTED__"
                    ? "Others"
                    : subcategory
                    ? `${category} · ${subcategory}`
                    : category}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Dompet Default</label>
            <button
              type="button"
              onClick={() => setPickerView("wallet")}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-2 truncate font-medium text-slate-900">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                  style={{
                    backgroundColor:
                      walletList.find((w) => w.name === wallet)?.color || "#0F766E",
                  }}
                >
                  <WalletIcon
                    icon={walletList.find((w) => w.name === wallet)?.icon || "wallet"}
                    className="h-3 w-3"
                  />
                </span>
                <span className="truncate">{wallet || "Pilih dompet"}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Estimasi (IDR)</label>
              <CurrencyInput
                value={amount}
                onValueChange={(raw) => setBillField("amount", raw)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Frekuensi</label>
              <OptionSelect
                value={frequency}
                onChange={(val) =>
                  setBillField("frequency", val as "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY")
                }
                options={[
                  { value: "DAILY", label: "Harian (Daily)" },
                  { value: "WEEKLY", label: "Mingguan (Weekly)" },
                  { value: "MONTHLY", label: "Bulanan (Monthly)" },
                  { value: "YEARLY", label: "Tahunan (Yearly)" },
                ]}
                title="Pilih Frekuensi"
                ariaLabel="Frekuensi"
                className="w-full py-2 text-sm"
              />
            </div>
            {(frequency === "MONTHLY" || frequency === "YEARLY") && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Tanggal Rutin (1-31)</label>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={dueDay}
                  onChange={(e) => setBillField("dueDay", e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  required
                />
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Jatuh Tempo Berikutnya</label>
              <input
                type="date"
                value={nextDue}
                onChange={(e) => setBillField("nextDue", e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
          </div>
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <label className="flex cursor-pointer items-center justify-between gap-2 font-semibold text-slate-800">
              <span>Tampilkan Pratinjau di Kalender (Future Recurring)</span>
              <input
                type="checkbox"
                checked={futurePreview}
                onChange={(e) => setFuturePreview(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 font-semibold text-slate-800">
              <span>Tagihan Aktif</span>
              <input
                type="checkbox"
                checked={billActive}
                onChange={(e) => setBillActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
            </label>
          </div>
          <div className="flex items-center gap-2 pt-2">
            <button
              type="submit"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <Plus className="h-4 w-4" />
              Simpan Tagihan
            </button>
            {billIsDirty && (
              <button
                type="button"
                title="Reset draf tagihan"
                onClick={() => confirmDiscardBill()}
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

  const activeSummary = activeTab === "INCOME" ? summaryIncome : summary;
  const paidIds = new Set(activeSummary?.paid_bill_ids || []);
  const paidAtMap = activeSummary?.paid_at_by_bill_id || {};
  const visibleBills = bills
    .filter((b) => (b.bill_type === "INCOME" ? "INCOME" : "EXPENSE") === activeTab)
    .sort((a, b) => {
      const aPaid = paidIds.has(a.id) ? 1 : 0;
      const bPaid = paidIds.has(b.id) ? 1 : 0;
      if (aPaid !== bPaid) return aPaid - bPaid;
      if (aPaid === 1 && bPaid === 1) {
        const aTs = paidAtMap[String(a.id)] || "";
        const bTs = paidAtMap[String(b.id)] || "";
        if (aTs !== bTs) return aTs.localeCompare(bTs);
      }
      return a.next_due_date.localeCompare(b.next_due_date) || a.id - b.id;
    });

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900">Recurring</h2>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={triggerLocalNotification}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Bell className="h-4 w-4 text-teal-700" />
              Tes Pengingat
            </button>
            <button
              type="button"
              onClick={openCreateBill}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800"
            >
              <Plus className="h-4 w-4" />
              {activeTab === "INCOME" ? "Tambah Income" : "Tambah Tagihan"}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("EXPENSE")}
            className={`rounded-lg py-2 font-bold transition ${
              activeTab === "EXPENSE"
                ? "bg-teal-700 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Bills ({bills.filter((b) => b.bill_type !== "INCOME").length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("INCOME")}
            className={`rounded-lg py-2 font-bold transition ${
              activeTab === "INCOME"
                ? "bg-emerald-700 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Income ({bills.filter((b) => b.bill_type === "INCOME").length})
          </button>
        </div>
      </div>

      {activeSummary && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm sm:col-span-1">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              {activeTab === "INCOME" ? "Total Income" : "Total Tagihan"}
            </div>
            <div className="mt-1 whitespace-nowrap text-lg font-extrabold tabular-nums text-slate-900 sm:text-base">
              {formatIDR(activeSummary.total_bills_amount)}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-500">
              {activeSummary.total_bills_count} jadwal aktif
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 shadow-sm">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
              {activeTab === "INCOME" ? "Sudah Diterima" : "Sudah Dibayar"}
            </div>
            <div className="mt-1 whitespace-nowrap text-sm font-extrabold tabular-nums text-emerald-800 sm:text-base">
              {formatIDR(activeSummary.paid_this_month_amount)}
            </div>
            <div className="mt-0.5 text-[10px] text-emerald-700">
              {activeSummary.paid_this_month_count} bulan ini
            </div>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 shadow-sm">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">
              {activeTab === "INCOME" ? "Belum Diterima" : "Belum Dibayar"}
            </div>
            <div className="mt-1 whitespace-nowrap text-sm font-extrabold tabular-nums text-amber-900 sm:text-base">
              {formatIDR(activeSummary.unpaid_this_month_amount)}
            </div>
            <div className="mt-0.5 text-[10px] text-amber-800">
              {activeSummary.unpaid_this_month_count} bulan ini
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {error}
        </div>
      )}

      {/* Bills / Income List */}
      {refreshing && bills.length > 0 && (
        <PageLoadingBanner label="Memperbarui tagihan rutin..." />
      )}
      {initialLoading && bills.length === 0 ? (
        <PageLoadingSkeleton label="Memuat tagihan rutin..." count={4} columnsClass="md:grid-cols-2" />
      ) : (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {visibleBills.map((bill) => {
          const isInc = bill.bill_type === "INCOME";
          const isPaid = Boolean(activeSummary?.paid_bill_ids?.includes(bill.id));
          return (
          <div
            key={bill.id}
            className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-base font-bold text-slate-900">{bill.title}</h3>
                {isPaid && (
                  <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                    <CheckCircle2 className="h-3 w-3" />
                    {isInc ? "Sudah Diterima" : "Sudah Dibayar"}
                  </span>
                )}
                <p className="mt-1 text-xs text-slate-600">
                  Jadwal: <strong>{bill.next_due_date}</strong> (
                  {bill.days_until_due < 0
                    ? `telat ${Math.abs(bill.days_until_due)} hari`
                    : bill.days_until_due === 0
                    ? "hari ini"
                    : `${bill.days_until_due} hari lagi`}
                  )
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div
                  className={`whitespace-nowrap text-base font-bold tabular-nums sm:text-lg ${
                    isInc ? "text-emerald-700" : "text-slate-900"
                  }`}
                >
                  {isInc ? `+${formatIDR(bill.amount)}` : formatIDR(bill.amount)}
                </div>
                <div className="mt-1 flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => openEditBill(bill)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-teal-700"
                    title="Edit"
                    aria-label="Edit"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDeleteBill(bill)}
                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                    title="Hapus"
                    aria-label="Hapus"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>

            <button
              onClick={() => handleOneTapPay(bill)}
              className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white ${
                isInc
                  ? "bg-emerald-700 hover:bg-emerald-800"
                  : "bg-teal-700 hover:bg-teal-800"
              }`}
            >
              <CheckCircle2 className="h-4 w-4" />
              {isInc ? "Catat & Terima Sekarang" : "Catat & Bayar Sekarang"}
            </button>
          </div>
          );
        })}

        {visibleBills.length === 0 && (
          <EmptyState
            className="md:col-span-2"
            icon={<BellRing className="h-7 w-7" />}
            title={
              activeTab === "INCOME"
                ? "Belum Ada Income Berulang"
                : "Belum Ada Tagihan Rutin"
            }
            description={
              activeTab === "INCOME"
                ? "Tambahkan jadwal pemasukan rutin seperti bunga tabungan atau gaji."
                : "Tambahkan tagihan rutin seperti kos, listrik, atau langganan agar tidak terlewat."
            }
            actionLabel={activeTab === "INCOME" ? "Tambah Income" : "Tambah Tagihan"}
            onAction={openCreateBill}
          />
        )}
      </div>
      )}

      <ConfirmDialog
        open={pendingDeleteBill !== null}
        title="Hapus Tagihan Rutin?"
        description={
          pendingDeleteBill
            ? `Tagihan "${pendingDeleteBill.title}" (${formatIDR(pendingDeleteBill.amount)}) akan dihapus permanen.`
            : ""
        }
        confirmLabel="Ya, Hapus"
        cancelLabel="Batal"
        danger
        onConfirm={() => {
          if (pendingDeleteBill) handleDelete(pendingDeleteBill.id);
          setPendingDeleteBill(null);
        }}
        onCancel={() => setPendingDeleteBill(null)}
      />
    </div>
  );
};
