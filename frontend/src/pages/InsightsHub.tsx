import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Flame,
  Hourglass,
  Plus,
  Radar,
  ShieldAlert,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import {
  apiFetch,
  CategoryDetail,
  DashboardPayload,
  fetchCategoryDetails,
  fetchWallets,
  formatIDR,
  RecurringBill,
  TransactionRow,
  WalletBalance,
} from "../lib/api";
import { CategoryPickerPage } from "../components/CategoryPickerPage";
import { CategoryIcon } from "../components/CategoryVisuals";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CurrencyInput } from "../components/CurrencyInput";
import { useFullscreenPage } from "../lib/fullscreen";
import { PageLoadingBanner, PageLoadingSkeleton } from "../components/PageLoading";
import { WalletPickerPage } from "../components/WalletPickerPage";
import { WalletIcon } from "../components/WalletVisuals";
import { notifyFeedback } from "../lib/feedback";
import { generateIdempotencyKey } from "../lib/offlineQueue";

interface QuarantineItem {
  id: number;
  title: string;
  amount: number;
  category: string;
  subcategory?: string;
  wallet: string;
  cool_off_until: string;
  status: "PENDING" | "APPROVED" | "DISMISSED";
  can_promote: boolean;
  remaining_seconds: number;
}

function formatRemaining(sec: number): string {
  if (sec <= 0) return "Siap diputuskan";
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return `${hrs}j ${mins}m lagi`;
}

interface InsightsHubProps {
  accountId?: number | null;
}

export const InsightsHub: React.FC<InsightsHubProps> = ({ accountId = null }) => {
  const [dash, setDash] = useState<DashboardPayload | null>(null);
  const [txs, setTxs] = useState<TransactionRow[]>([]);
  const [bills, setBills] = useState<RecurringBill[]>([]);
  const [quarantine, setQuarantine] = useState<QuarantineItem[]>([]);
  const [catDetails, setCatDetails] = useState<CategoryDetail[]>([]);
  const [wallets, setWallets] = useState<WalletBalance[]>([]);
  const [viewMode, setViewMode] = useState<"hub" | "add_quarantine" | "add_split">("hub");
  const [pickerMode, setPickerMode] = useState<null | "category" | "wallet">(null);
  const [pendingDeleteQuarantine, setPendingDeleteQuarantine] = useState<QuarantineItem | null>(null);
  const [paydayDay, setPaydayDay] = useState<number>(() => {
    const saved = Number(localStorage.getItem("mc_payday_day") || "25");
    return saved >= 1 && saved <= 31 ? saved : 25;
  });

  // Quarantine form
  const [qTitle, setQTitle] = useState("");
  const [qAmount, setQAmount] = useState("150000");
  const [qCategory, setQCategory] = useState("Belanja");
  const [qSubcategory, setQSubcategory] = useState("");
  const [qWallet, setQWallet] = useState("SeaBank");
  const [qHours, setQHours] = useState("24");

  // Patungan / Split quick note form
  const [splitTitle, setSplitTitle] = useState("");
  const [splitTotal, setSplitTotal] = useState("120000");
  const [splitPeople, setSplitPeople] = useState("2");
  const [splitFriend, setSplitFriend] = useState("");

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  useFullscreenPage(viewMode !== "hub" || pickerMode !== null);

  const loadAll = async () => {
    setErr(null);
    if (!dash) setInitialLoading(true);
    else setRefreshing(true);
    try {
      const accQs = accountId !== null && accountId !== undefined ? `&account_id=${accountId}` : "";
      const txQs = accountId !== null && accountId !== undefined ? `?account_id=${accountId}` : "";
      const [dRes, tRes, bRes, qRes, cRes, wRes] = await Promise.all([
        apiFetch<DashboardPayload>(`/api/dashboard?period=Semua${accQs}`),
        apiFetch<{ items: TransactionRow[] }>(`/api/transactions${txQs}`),
        apiFetch<{ items: RecurringBill[] }>("/api/bills?active_only=true"),
        apiFetch<{ items: QuarantineItem[] }>("/api/quarantine"),
        fetchCategoryDetails("Semua").catch(() => ({ details: [] as CategoryDetail[] })),
        fetchWallets(false, false, accountId).catch(() => [] as WalletBalance[]),
      ]);
      setDash(dRes);
      setTxs(tRes.items || []);
      setBills(bRes.items || []);
      setQuarantine(qRes.items || []);
      if (cRes.details && cRes.details.length > 0) setCatDetails(cRes.details);
      const activeWs = wRes.filter((w) => !w.is_archived);
      setWallets(activeWs);
      if (activeWs.length > 0 && !activeWs.some((w) => w.name === qWallet)) {
        setQWallet(activeWs[0].name);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Gagal memuat modul Insights.");
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  useEffect(() => {
    if (viewMode === "hub" && pickerMode === null) return;
    const onBack = (e: Event) => {
      if (pickerMode !== null) {
        e.preventDefault();
        setPickerMode(null);
        return;
      }
      if (viewMode !== "hub") {
        e.preventDefault();
        setViewMode("hub");
      }
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
  }, [viewMode, pickerMode]);

  // 1. Safe-to-Spend & Payday Runway
  const runway = useMemo(() => {
    const totalBal = dash?.total_combined_balance ?? 0;
    const now = new Date();
    let nextPayday = new Date(now.getFullYear(), now.getMonth(), paydayDay);
    if (nextPayday <= now) {
      nextPayday = new Date(now.getFullYear(), now.getMonth() + 1, paydayDay);
    }
    const daysLeft = Math.max(
      1,
      Math.ceil((nextPayday.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    );
    const upcomingBillsTotal = bills
      .filter((b) => b.days_until_due >= 0 && b.days_until_due <= daysLeft)
      .reduce((acc, b) => acc + b.amount, 0);
    const safePool = totalBal - upcomingBillsTotal;
    const dailySafe = safePool / daysLeft;
    return { daysLeft, upcomingBillsTotal, safePool, dailySafe, nextPayday: nextPayday.toISOString().slice(0, 10) };
  }, [dash, bills, paydayDay]);

  // 3. Subscription & Admin Leakage Radar
  const leakage = useMemo(() => {
    const adminTx = txs.filter(
      (t) =>
        t.type === "Expense" &&
        /admin|biaya adm|subscription|premium|youtube|netflix|indihome/i.test(
          `${t.category} ${t.memo}`
        )
    );
    const monthlyBills = bills.reduce(
      (acc, b) =>
        acc +
        (b.frequency === "WEEKLY"
          ? b.amount * 4
          : b.frequency === "YEARLY"
          ? b.amount / 12
          : b.amount),
      0
    );
    const adminTotal = adminTx.reduce((acc, t) => acc + Math.abs(t.amount), 0);
    return { adminTx: adminTx.slice(0, 6), adminTotal, monthlyBills, yearlyEst: monthlyBills * 12 };
  }, [txs, bills]);

  // 5. Calendar & Streak View (active month of latest tx or today)
  const calendarInfo = useMemo(() => {
    const activeDates = new Set(
      txs.filter((t) => t.type !== "Transfer").map((t) => t.timestamp.slice(0, 10))
    );
    // Calculate current logging streak ending at latest tx date or today
    const sortedDates = Array.from(activeDates).sort().reverse();
    let streak = 0;
    if (sortedDates.length > 0) {
      let cursor = new Date(`${sortedDates[0]}T00:00:00`);
      for (const ds of sortedDates) {
        const curStr = cursor.toISOString().slice(0, 10);
        if (ds === curStr) {
          streak += 1;
          cursor.setDate(cursor.getDate() - 1);
        } else {
          break;
        }
      }
    }
    const refMonth = sortedDates[0]?.slice(0, 7) || new Date().toISOString().slice(0, 7);
    const [yr, mo] = refMonth.split("-").map(Number);
    const daysInMonth = new Date(yr, mo, 0).getDate();
    const cells = Array.from({ length: daysInMonth }, (_, i) => {
      const day = i + 1;
      const key = `${refMonth}-${String(day).padStart(2, "0")}`;
      const dayCount = txs.filter((t) => t.timestamp.slice(0, 10) === key).length;
      return { day, key, dayCount };
    });
    return { streak, refMonth, cells };
  }, [txs]);

  const handleAddQuarantine = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      await apiFetch("/api/quarantine", {
        method: "POST",
        body: JSON.stringify({
          title: qTitle.trim(),
          amount: parseFloat(qAmount) || 0,
          category: qCategory,
          subcategory: qSubcategory,
          wallet: qWallet,
          cool_off_hours: parseInt(qHours, 10) || 24,
        }),
      });
      setQTitle("");
      setQSubcategory("");
      setViewMode("hub");
      notifyFeedback("success", "Item masuk karantina cool-off.");
      await loadAll();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menambah karantina.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handlePromote = async (item: QuarantineItem, force = false) => {
    setErr(null);
    setMsg(null);
    try {
      await apiFetch(`/api/quarantine/${item.id}/promote?force=${force ? "true" : "false"}`, {
        method: "POST",
        headers: { "Idempotency-Key": generateIdempotencyKey("quar") },
      });
      notifyFeedback("success", `"${item.title}" dipromosikan ke Expense.`);
      await loadAll();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal mempromosikan item.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleDismiss = async (id: number) => {
    try {
      await apiFetch(`/api/quarantine/${id}/dismiss`, { method: "POST" });
      notifyFeedback("success", "Item karantina dibatalkan.");
      await loadAll();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal membatalkan item.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleDeleteQuarantine = async (id: number) => {
    try {
      await apiFetch(`/api/quarantine/${id}`, { method: "DELETE" });
      notifyFeedback("success", "Item karantina dihapus.");
      await loadAll();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menghapus item.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleSavePatungan = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    const total = parseFloat(splitTotal) || 0;
    const people = Math.max(2, parseInt(splitPeople, 10) || 2);
    const receivableAmt = Math.round(total - total / people);
    if (!splitTitle.trim() || receivableAmt <= 0) {
      setErr("Isi judul dan nominal patungan yang valid.");
      return;
    }
    try {
      await apiFetch("/api/debts", {
        method: "POST",
        body: JSON.stringify({
          title: `Patungan: ${splitTitle.trim()}`,
          debt_type: "RECEIVABLE",
          principal_amount: receivableAmt,
          counterparty: splitFriend.trim() || "Teman",
          memo: `Total ${formatIDR(total)} dibagi ${people} orang`,
        }),
      });
      setSplitTitle("");
      setSplitFriend("");
      setViewMode("hub");
      notifyFeedback(
        "success",
        `Dana talangan patungan ${formatIDR(receivableAmt)} dicatat ke RECEIVABLE (Debts).`
      );
      await loadAll();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal mencatat patungan.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const splitPerPerson = Math.round(
    (parseFloat(splitTotal) || 0) / Math.max(2, parseInt(splitPeople, 10) || 2)
  );
  const splitReceivable = Math.max(0, (parseFloat(splitTotal) || 0) - splitPerPerson);

  if (pickerMode === "category") {
    return (
      <CategoryPickerPage
        title="Pilih Kategori"
        categories={catDetails}
        selectedCategory={qCategory}
        selectedSubcategory={qSubcategory}
        allowSubcategories
        onSelect={(catName, subName) => {
          setQCategory(catName);
          setQSubcategory(subName);
          setPickerMode(null);
        }}
        onBack={() => setPickerMode(null)}
      />
    );
  }

  if (pickerMode === "wallet") {
    return (
      <WalletPickerPage
        title="Pilih Dompet"
        wallets={wallets}
        selectedWallet={qWallet}
        onSelect={(wName) => {
          setQWallet(wName);
          setPickerMode(null);
        }}
        onBack={() => setPickerMode(null)}
      />
    );
  }

  if (viewMode === "add_quarantine") {
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <button
          type="button"
          onClick={() => setViewMode("hub")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali
        </button>

        {err && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
            {err}
          </div>
        )}

        <form
          onSubmit={handleAddQuarantine}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <h2 className="text-base font-bold text-slate-900">Tambah Karantina Cool-Off</h2>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Barang / Keinginan</label>
            <input
              value={qTitle}
              maxLength={50}
              onChange={(e) => setQTitle(e.target.value)}
              placeholder="Contoh: Sepatu lari"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Nominal (IDR)</label>
              <CurrencyInput
                value={qAmount}
                onValueChange={setQAmount}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Durasi Cool-Off (jam)</label>
              <input
                type="number"
                min="1"
                max="168"
                value={qHours}
                onChange={(e) => setQHours(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Kategori</label>
            <button
              type="button"
              onClick={() => setPickerMode("category")}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-2 truncate font-medium text-slate-900">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                  style={{
                    backgroundColor:
                      catDetails.find((c) => c.name === qCategory)?.color || "#0F766E",
                  }}
                >
                  <CategoryIcon
                    icon={catDetails.find((c) => c.name === qCategory)?.icon || "tag"}
                    className="h-3 w-3"
                  />
                </span>
                <span className="truncate">
                  {qSubcategory ? `${qCategory} · ${qSubcategory}` : qCategory}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Dompet</label>
            <button
              type="button"
              onClick={() => setPickerMode("wallet")}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <span className="flex min-w-0 items-center gap-2 truncate font-medium text-slate-900">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
                  style={{
                    backgroundColor:
                      wallets.find((w) => w.name === qWallet)?.color || "#0F766E",
                  }}
                >
                  <WalletIcon
                    icon={wallets.find((w) => w.name === qWallet)?.icon || "wallet"}
                    className="h-3 w-3"
                  />
                </span>
                <span className="truncate">{qWallet}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          </div>
          <button
            type="submit"
            className="w-full rounded-lg bg-amber-600 py-2.5 text-sm font-bold text-white hover:bg-amber-700"
          >
            Karantina {qHours}j
          </button>
        </form>
      </div>
    );
  }

  if (viewMode === "add_split") {
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <button
          type="button"
          onClick={() => setViewMode("hub")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali
        </button>

        {err && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
            {err}
          </div>
        )}

        <form
          onSubmit={handleSavePatungan}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-xs shadow-sm"
        >
          <h2 className="text-base font-bold text-slate-900">Buat Catatan Patungan</h2>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">Acara / Tagihan</label>
            <input
              value={splitTitle}
              maxLength={50}
              onChange={(e) => setSplitTitle(e.target.value)}
              placeholder="Contoh: Makan Malam Tim"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">Total Bill (IDR)</label>
              <CurrencyInput
                value={splitTotal}
                onValueChange={setSplitTotal}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">Jumlah Orang</label>
              <input
                type="number"
                min="2"
                max="50"
                value={splitPeople}
                onChange={(e) => setSplitPeople(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">Nama Teman / Grup (opsional)</label>
            <input
              value={splitFriend}
              maxLength={50}
              onChange={(e) => setSplitFriend(e.target.value)}
              placeholder="Contoh: Tim Kantor"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="rounded-lg border border-sky-200 bg-sky-100/60 p-3 text-sky-900">
            Porsi pribadi: <strong>{formatIDR(splitPerPerson)}</strong> · Dana talangan:{" "}
            <strong>{formatIDR(splitReceivable)}</strong>
          </div>
          <button
            type="submit"
            className="w-full rounded-lg bg-teal-700 py-2.5 text-sm font-bold text-white hover:bg-teal-800"
          >
            Catat Talangan ke Debts
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {err}
        </div>
      )}

      {/* 1. Safe-to-Spend & Payday Runway */}
      {refreshing && dash && (
        <PageLoadingBanner label="Memperbarui insights..." />
      )}
      {initialLoading && !dash ? (
        <PageLoadingSkeleton label="Memuat insights..." count={3} variant="list" />
      ) : (
      <>
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-teal-800">
            <ShieldAlert className="h-5 w-5" />
            <h2 className="text-base font-bold text-slate-900">
              Safe-to-Spend &amp; Payday Runway
            </h2>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <label className="font-semibold text-slate-600">Tgl Gajian:</label>
            <input
              type="number"
              min="1"
              max="31"
              value={paydayDay}
              onChange={(e) => {
                const v = Math.min(31, Math.max(1, parseInt(e.target.value, 10) || 25));
                setPaydayDay(v);
                localStorage.setItem("mc_payday_day", String(v));
              }}
              className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-center font-bold"
            />
          </div>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-xs font-semibold text-slate-600">
              Aman Harian ({runway.daysLeft} hari → {runway.nextPayday})
            </div>
            <div
              className={`mt-1 text-xl font-bold ${
                runway.dailySafe >= 0 ? "text-emerald-700" : "text-red-700"
              }`}
            >
              {formatIDR(runway.dailySafe)} / hari
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-xs font-semibold text-slate-600">
              Tagihan Tetap Sebelum Gajian
            </div>
            <div className="mt-1 text-xl font-bold text-amber-800">
              {formatIDR(runway.upcomingBillsTotal)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-xs font-semibold text-slate-600">
              Sisa Saldo Bebas (Non-Transfer)
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900">
              {formatIDR(runway.safePool)}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Impulse Quarantine (24h Cool-Off) */}
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-amber-800">
            <Hourglass className="h-5 w-5" />
            <h2 className="text-base font-bold text-slate-900">
              Impulse Quarantine
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setViewMode("add_quarantine")}
            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Tambah Karantina
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {quarantine.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-slate-900">{item.title}</span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        item.status === "APPROVED"
                          ? "border-emerald-300 bg-emerald-100 text-emerald-800"
                          : item.status === "DISMISSED"
                          ? "border-slate-300 bg-slate-200 text-slate-700"
                          : "border-amber-300 bg-amber-100 text-amber-900"
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {formatIDR(item.amount)} · {item.subcategory ? `${item.category} · ${item.subcategory}` : item.category} · {item.wallet}
                  </p>
                  {item.status === "PENDING" && (
                    <p className="mt-0.5 text-[11px] font-semibold text-amber-800">
                      {formatRemaining(item.remaining_seconds)} (selesai {item.cool_off_until})
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPendingDeleteQuarantine(item)}
                  className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                  title="Hapus karantina"
                  aria-label="Hapus karantina"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {item.status === "PENDING" && (
                <div className="flex gap-2">
                  <button
                    onClick={() => handlePromote(item, false)}
                    disabled={!item.can_promote}
                    title={
                      item.can_promote
                        ? "Promosikan ke Expense"
                        : "Tunggu sampai cool-off selesai"
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-teal-700 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-45"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Beli (Expense)
                  </button>
                  <button
                    onClick={() => handleDismiss(item.id)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Batal Beli
                  </button>
                </div>
              )}
            </div>
          ))}
          {quarantine.length === 0 && (
            <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 md:col-span-2">
              Belum ada barang di karantina impulse buying.
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 3. Subscription & Admin Leakage Radar */}
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-red-700">
            <Radar className="h-5 w-5" />
            <h3 className="text-sm font-bold text-slate-900">
              Subscription &amp; Admin Leakage Radar
            </h3>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <span className="text-slate-600">Estimasi Rutin / Bulan</span>
              <div className="mt-0.5 text-base font-bold text-slate-900">
                {formatIDR(leakage.monthlyBills)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <span className="text-slate-600">Opportunity Cost / Tahun</span>
              <div className="mt-0.5 text-base font-bold text-red-700">
                {formatIDR(leakage.yearlyEst)}
              </div>
            </div>
          </div>
          <div className="text-xs text-slate-600">
            Total biaya admin / langganan tercatat: <strong>{formatIDR(leakage.adminTotal)}</strong>
          </div>
          <ul className="divide-y divide-slate-100 text-xs">
            {leakage.adminTx.map((t) => (
              <li key={t.id} className="flex justify-between py-1.5">
                <span className="truncate pr-2 text-slate-700">
                  {t.category} — {t.memo || t.date_display}
                </span>
                <strong className="whitespace-nowrap text-red-700">
                  {formatIDR(Math.abs(t.amount))}
                </strong>
              </li>
            ))}
          </ul>
        </div>

        {/* 4. Patungan / Split Quick Note */}
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-sky-800">
            <Users className="h-5 w-5" />
            <h3 className="text-sm font-bold text-slate-900">
              Patungan / Split Bill
            </h3>
          </div>
          <p className="text-xs text-slate-600">
            Hitung pembagian tagihan bersama dan langsung catat dana talangan ke menu Debts.
          </p>
          <button
            type="button"
            onClick={() => setViewMode("add_split")}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-700 py-2.5 text-xs font-bold text-white hover:bg-teal-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Buat Catatan Patungan
          </button>
        </div>
      </div>

      {/* 5. Calendar & Streak View */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-teal-800">
            <CalendarDays className="h-5 w-5" />
            <h3 className="text-sm font-bold text-slate-900">
              Kalender Transaksi ({calendarInfo.refMonth})
            </h3>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100 px-3 py-0.5 text-xs font-bold text-emerald-800">
            <Flame className="h-3.5 w-3.5" />
            Streak Catat: {calendarInfo.streak} hari
          </span>
        </div>
        <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-10">
          {calendarInfo.cells.map((cell) => (
            <div
              key={cell.key}
              className={`rounded-lg border p-2 text-center text-[11px] ${
                cell.dayCount > 0
                  ? "border-teal-300 bg-teal-50 font-bold text-teal-800"
                  : "border-slate-200 bg-slate-50 text-slate-500"
              }`}
            >
              <div>{cell.day}</div>
              <div className="text-[9px]">
                {cell.dayCount > 0 ? `${cell.dayCount} tx` : "-"}
              </div>
            </div>
          ))}
        </div>
      </div>
      </>
      )}

      <ConfirmDialog
        open={pendingDeleteQuarantine !== null}
        title="Hapus Item Karantina?"
        description={
          pendingDeleteQuarantine
            ? `Item "${pendingDeleteQuarantine.title}" (${formatIDR(pendingDeleteQuarantine.amount)}) akan dihapus.`
            : ""
        }
        confirmLabel="Ya, Hapus"
        cancelLabel="Batal"
        danger
        onConfirm={() => {
          if (pendingDeleteQuarantine) handleDeleteQuarantine(pendingDeleteQuarantine.id);
          setPendingDeleteQuarantine(null);
        }}
        onCancel={() => setPendingDeleteQuarantine(null)}
      />
    </div>
  );
};
