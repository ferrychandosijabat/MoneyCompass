import React, { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ArrowLeft, ChevronRight, Loader2, Sparkles } from "lucide-react";
import { DailyTransactionList } from "../components/DailyTransactionList";
import { MonthHeaderBar } from "../components/MonthHeaderBar";
import {
  apiFetch,
  BudgetStatusResponse,
  CategoryStyle,
  fetchCategoryDetails,
  fetchMonthlyOverview,
  fetchMonthlyTrend,
  fetchWallets,
  formatIDR,
  MonthlyOverview,
  MonthlyTrendPoint,
  Preferences,
  TransactionRow,
} from "../lib/api";
import { useTheme } from "../lib/theme";

interface StatisticViewProps {
  monthKey: string;
  onChangeMonth: (next: string) => void;
  accountId: number | null;
  preferences: Preferences;
  pendingCount: number;
  onOpenPending: () => void;
  onNavigate: (tab: string) => void;
  onOpenTransaction?: (tx: TransactionRow) => void;
  refreshToken?: number;
}

export const StatisticView: React.FC<StatisticViewProps> = ({
  monthKey,
  onChangeMonth,
  accountId,
  preferences,
  pendingCount,
  onOpenPending,
  onNavigate,
  onOpenTransaction,
  refreshToken = 0,
}) => {
  const [overview, setOverview] = useState<MonthlyOverview | null>(null);
  const [budget, setBudget] = useState<BudgetStatusResponse | null>(null);
  const [trend, setTrend] = useState<MonthlyTrendPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [structureMode, setStructureMode] = useState<"Expense" | "Income">("Expense");
  const [drillCat, setDrillCat] = useState<{
    category: string;
    color: string;
    icon: string;
    mode: "Expense" | "Income";
    total: number;
  } | null>(null);
  const [drillTxs, setDrillTxs] = useState<TransactionRow[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);
  const [catStyles, setCatStyles] = useState<Record<string, CategoryStyle>>({});
  const [walletStyles, setWalletStyles] = useState<Record<string, CategoryStyle>>({});

  const { theme } = useTheme();
  const isDark = theme === "dark";
  const dateLocale = preferences.language === "en" ? "en-US" : "id-ID";
  const tooltipStyle: React.CSSProperties = {
    backgroundColor: isDark ? "#0F172A" : "#FFFFFF",
    border: isDark ? "1px solid #334155" : "1px solid #E2E8F0",
    borderRadius: "10px",
    boxShadow: "0 10px 25px rgba(0, 0, 0, 0.25)",
    color: isDark ? "#F8FAFC" : "#0F172A",
    fontSize: "12px",
    padding: "8px 12px",
  };

  const loadAll = async () => {
    setLoading(true);
    try {
      const [ov, b, tr, cds, ws] = await Promise.all([
        fetchMonthlyOverview(monthKey, accountId),
        apiFetch<BudgetStatusResponse>(`/api/budgets?month=${encodeURIComponent(monthKey)}`),
        fetchMonthlyTrend(monthKey, 6, accountId).catch(() => []),
        fetchCategoryDetails("Semua").catch(() => ({ details: [] })),
        fetchWallets(false, true, accountId).catch(() => []),
      ]);
      setOverview(ov);
      setBudget(b);
      setTrend(tr);
      setCatStyles(
        Object.fromEntries(
          (cds.details || []).map((c) => [c.name, { color: c.color, icon: c.icon }])
        )
      );
      setWalletStyles(
        Object.fromEntries(ws.map((w) => [w.name, { color: w.color, icon: w.icon }]))
      );
    } catch {
      // handled gracefully
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setDrillCat(null);
    setDrillTxs([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthKey, accountId]);

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    monthKey,
    accountId,
    preferences.first_day_of_month,
    preferences.carry_over,
    preferences.ignore_future_balance,
    refreshToken,
  ]);

  useEffect(() => {
    if (!drillCat) return;
    const onBack = (e: Event) => {
      e.preventDefault();
      setDrillCat(null);
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
  }, [drillCat]);

  const loadDrillTransactions = async (
    item: { category: string; color: string; icon: string; mode: "Expense" | "Income"; total: number },
    ov: MonthlyOverview | null = overview
  ) => {
    if (!ov) return;
    setDrillLoading(true);
    try {
      const params = new URLSearchParams({
        start_dt: `${ov.period_start} 00:00:00`,
        end_dt: `${ov.period_end} 23:59:59`,
        category: item.category,
        tx_type: item.mode,
      });
      if (accountId !== null && accountId !== undefined) {
        params.set("account_id", String(accountId));
      }
      const res = await apiFetch<{ items: TransactionRow[] }>(
        `/api/transactions?${params.toString()}`
      );
      setDrillTxs(res.items || []);
    } catch {
      setDrillTxs([]);
    } finally {
      setDrillLoading(false);
    }
  };

  const openDrill = (entry: {
    category: string;
    color: string;
    icon: string;
    amount: number;
  }) => {
    const target = {
      category: entry.category,
      color: entry.color,
      icon: entry.icon,
      mode: structureMode,
      total: entry.amount,
    };
    setDrillCat(target);
    loadDrillTransactions(target);
  };

  const structureItems =
    structureMode === "Income"
      ? overview?.income_structure || []
      : overview?.expense_structure || [];

  const varItems = budget?.variable_items || budget?.items || [];
  const fixItems = budget?.fix_spending_items || [];

  if (drillCat && overview) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => setDrillCat(null)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali ke Statistik
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className="h-3.5 w-3.5 shrink-0 rounded-full"
                style={{ backgroundColor: drillCat.color }}
              />
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-slate-900">
                  {drillCat.category}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {drillCat.mode === "Income" ? "Pemasukan" : "Pengeluaran"} ·{" "}
                  {overview.period_start} s/d {overview.period_end}
                </p>
              </div>
            </div>
            <div
              className="shrink-0 text-right text-base font-extrabold"
              style={{
                color:
                  drillCat.mode === "Income"
                    ? preferences.income_color
                    : preferences.expense_color,
              }}
            >
              {formatIDR(drillCat.mode === "Income" ? drillCat.total : -Math.abs(drillCat.total))}
            </div>
          </div>
        </div>

        {drillLoading ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-10 text-xs font-semibold text-slate-500 shadow-sm">
            <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
            Memuat transaksi...
          </div>
        ) : (
          <DailyTransactionList
            transactions={drillTxs}
            categoryStyles={catStyles}
            walletStyles={walletStyles}
            dateLocale={dateLocale}
            incomeColor={preferences.income_color}
            expenseColor={preferences.expense_color}
            emptyMessage={`Belum ada transaksi ${drillCat.category} pada periode ini.`}
            onOpenTransaction={onOpenTransaction}
            onTransactionsChanged={async () => {
              await loadAll();
              await loadDrillTransactions(drillCat);
            }}
            accountId={accountId}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <MonthHeaderBar
        monthKey={monthKey}
        onChangeMonth={onChangeMonth}
        income={overview?.income ?? 0}
        expense={overview?.expense ?? 0}
        net={overview?.net ?? 0}
        carryOverEnabled={overview?.carry_over_enabled}
        carryOverAmount={overview?.carry_over_amount}
        incomeColor={preferences.income_color}
        expenseColor={preferences.expense_color}
        pendingCount={pendingCount}
        onOpenPending={onOpenPending}
      />

      {/* Opening / Ending Balance */}
      {loading && overview && (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 shadow-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700" />
          <span>Memuat data periode...</span>
        </div>
      )}
      <div className={`grid grid-cols-2 gap-3 transition-opacity ${loading && overview ? "opacity-60" : ""}`}>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Opening balance
          </div>
          <div className="mt-1 text-lg font-extrabold text-slate-900">
            {formatIDR(overview?.opening_balance ?? 0)}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-500">
            Awal periode {overview?.period_start || ""}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Ending balance
          </div>
          <div className="mt-1 text-lg font-extrabold text-teal-700">
            {formatIDR(overview?.ending_balance ?? 0)}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-500">
            {overview?.ignore_future_balance
              ? "Ignore future balance aktif"
              : `Akhir periode ${overview?.period_end || ""}`}
          </div>
        </div>
      </div>

      {/* 6-Month Cashflow Trend */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Tren Arus Kas (6 Bulan)</h3>
          <div className="flex items-center gap-3 text-[11px] font-semibold">
            <span className="inline-flex items-center gap-1 text-slate-600">
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: preferences.income_color || "#059669" }}
              />
              Masuk
            </span>
            <span className="inline-flex items-center gap-1 text-slate-600">
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: preferences.expense_color || "#DC2626" }}
              />
              Keluar
            </span>
          </div>
        </div>
        {trend.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500">
            Belum ada data tren untuk periode ini.
          </div>
        ) : (
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trend} margin={{ top: 4, right: 6, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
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
                  formatter={(v: number) => formatIDR(v)}
                  contentStyle={tooltipStyle}
                  labelStyle={{
                    color: isDark ? "#CBD5E1" : "#334155",
                    fontWeight: 700,
                    marginBottom: "4px",
                  }}
                  itemStyle={{
                    fontWeight: 600,
                    padding: "1px 0",
                  }}
                  cursor={{
                    fill: isDark
                      ? "rgba(148, 163, 184, 0.14)"
                      : "rgba(15, 23, 42, 0.06)",
                  }}
                />
                <Bar
                  dataKey="income"
                  name="Income"
                  fill={preferences.income_color || "#059669"}
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="expense"
                  name="Expense"
                  fill={preferences.expense_color || "#DC2626"}
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Expense / Income Structure Donut */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              {structureMode === "Income" ? "Income Structure" : "Expense Structure"}
            </h3>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setStructureMode("Expense")}
                className={`rounded-md px-2 py-0.5 transition ${
                  structureMode === "Expense"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Pengeluaran
              </button>
              <button
                type="button"
                onClick={() => setStructureMode("Income")}
                className={`rounded-md px-2 py-0.5 transition ${
                  structureMode === "Income"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Pemasukan
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("insights")}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-teal-700 hover:bg-slate-100"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Insights
          </button>
        </div>

        {loading && !overview ? (
          <div className="py-8 text-center text-xs text-slate-500">Memuat grafik...</div>
        ) : !overview || structureItems.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            {structureMode === "Income"
              ? "Belum ada pemasukan pada periode ini."
              : "Belum ada pengeluaran pada periode ini."}
          </div>
        ) : (
          <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-2">
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={structureItems}
                    dataKey="amount"
                    nameKey="category"
                    innerRadius={52}
                    outerRadius={82}
                    paddingAngle={2}
                    onClick={(entry) => {
                      if (entry && entry.category) openDrill(entry);
                    }}
                    className="cursor-pointer outline-none"
                  >
                    {structureItems.map((entry) => (
                      <Cell key={entry.category} fill={entry.color || "#0F766E"} />
                    ))}
                  </Pie>
                  <Tooltip
                  formatter={(v: number) => formatIDR(v)}
                  contentStyle={tooltipStyle}
                  labelStyle={{
                    color: isDark ? "#CBD5E1" : "#334155",
                    fontWeight: 700,
                    marginBottom: "4px",
                  }}
                  itemStyle={{
                    fontWeight: 600,
                    padding: "1px 0",
                  }}
                  cursor={{
                    fill: isDark
                      ? "rgba(148, 163, 184, 0.14)"
                      : "rgba(15, 23, 42, 0.06)",
                  }}
                />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1">
              {structureItems.map((item) => (
                <button
                  key={item.category}
                  type="button"
                  onClick={() => openDrill(item)}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition hover:bg-slate-50"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="truncate font-semibold text-slate-800">{item.category}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 pl-2 text-right">
                    <span className="font-bold text-slate-900">{formatIDR(item.amount)}</span>
                    <span className="text-[10px] text-slate-500">{item.pct}%</span>
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Explicit Terpakai / Anggaran (Variable vs Fix Spending) */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Terpakai / Anggaran</h3>
          <button
            type="button"
            onClick={() => onNavigate("budgets")}
            className="text-xs font-semibold text-teal-700 hover:underline"
          >
            Kelola →
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <div className="text-[10px] font-semibold uppercase text-slate-500">
              Budget Variabel
            </div>
            <div className="mt-0.5 font-extrabold text-slate-900">
              {formatIDR(budget?.variable_spent ?? 0)} / {formatIDR(budget?.variable_limit ?? 0)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <div className="text-[10px] font-semibold uppercase text-slate-500">
              Fix Spending
            </div>
            <div className="mt-0.5 font-extrabold text-slate-900">
              {formatIDR(budget?.fix_spending_spent ?? 0)} / {formatIDR(budget?.fix_spending_limit ?? 0)}
            </div>
          </div>
        </div>

        {[...varItems, ...fixItems].length === 0 ? (
          <div className="py-3 text-center text-xs text-slate-500">
            Belum ada anggaran untuk bulan ini.
          </div>
        ) : (
          <div className="space-y-2.5">
            {[...varItems, ...fixItems].map((it) => (
              <div key={it.id} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">
                    {it.name || it.category}
                    {it.is_fix_spending && (
                      <span className="ml-1.5 rounded bg-slate-200 px-1.5 py-0.5 text-[9px] font-bold text-slate-700">
                        FIX
                      </span>
                    )}
                  </span>
                  <span className="font-bold text-slate-700">
                    {formatIDR(it.spent_amount)} / {formatIDR(it.effective_limit)}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, it.utilization_pct)}%`,
                      backgroundColor:
                        it.status === "OVER BUDGET"
                          ? "#DC2626"
                          : it.status === "NEAR LIMIT"
                          ? "#D97706"
                          : it.color || "#059669",
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
