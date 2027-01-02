import React, { useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2, Pencil, Plus, Target, Trash2 } from "lucide-react";
import { ColorPickerPanel } from "../components/ColorPalette";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CurrencyInput } from "../components/CurrencyInput";
import { EmptyState } from "../components/EmptyState";
import { PageLoadingBanner, PageLoadingSkeleton } from "../components/PageLoading";
import { WalletPickerPage } from "../components/WalletPickerPage";
import { WalletIcon } from "../components/WalletVisuals";
import {
  contributeGoalApi,
  createGoalApi,
  deleteGoalApi,
  fetchGoals,
  fetchWallets,
  formatIDR,
  GoalItem,
  updateGoalApi,
  WalletBalance,
} from "../lib/api";
import { notifyFeedback } from "../lib/feedback";
import { useFullscreenPage } from "../lib/fullscreen";

interface GoalsProps {
  accountId: number | null;
  onTransactionRecorded?: () => void;
}

const CircularProgress: React.FC<{ pct: number; color: string }> = ({ pct, color }) => {
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(100, Math.max(0, pct)) / 100) * circumference;

  return (
    <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
      <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64">
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke="currentColor"
          className="text-slate-200"
          strokeWidth="6"
        />
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke={color || "#0F766E"}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <span className="absolute text-xs font-extrabold text-slate-900">
        {Math.round(pct)}%
      </span>
    </div>
  );
};

export const Goals: React.FC<GoalsProps> = ({ accountId, onTransactionRecorded }) => {
  const [filter, setFilter] = useState<"ONGOING" | "ACHIEVED">("ONGOING");
  const [goals, setGoals] = useState<GoalItem[]>([]);
  const [wallets, setWallets] = useState<WalletBalance[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [targetAmount, setTargetAmount] = useState("1000000");
  const [currentAmount, setCurrentAmount] = useState("0");
  const [targetDate, setTargetDate] = useState("");
  const [color, setColor] = useState("#0F766E");
  const [currency, setCurrency] = useState("IDR");
  const [contribMap, setContribMap] = useState<Record<number, string>>({});
  const [useWalletDeposit, setUseWalletDeposit] = useState<Record<number, boolean>>({});
  const [depositWalletMap, setDepositWalletMap] = useState<Record<number, string>>({});
  const [walletPickerGoalId, setWalletPickerGoalId] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pendingDeleteGoalId, setPendingDeleteGoalId] = useState<number | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  useFullscreenPage(showForm || walletPickerGoalId !== null);

  const load = async () => {
    if (goals.length === 0) setInitialLoading(true);
    else setRefreshing(true);
    try {
      const items = await fetchGoals(filter, accountId);
      setGoals(items);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Gagal memuat goal.");
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, accountId]);

  useEffect(() => {
    fetchWallets(false, false, accountId)
      .then((ws) => setWallets(ws.filter((w) => !w.is_archived)))
      .catch(() => setWallets([]));
  }, [accountId]);

  useEffect(() => {
    if (!showForm && walletPickerGoalId === null) return;
    const onBack = (e: Event) => {
      if (walletPickerGoalId !== null) {
        e.preventDefault();
        setWalletPickerGoalId(null);
        return;
      }
      if (showForm) {
        e.preventDefault();
        setShowForm(false);
        setEditingGoalId(null);
      }
    };
    window.addEventListener("mc-back", onBack);
    return () => window.removeEventListener("mc-back", onBack);
  }, [showForm, walletPickerGoalId]);

  const openCreateGoal = () => {
    setEditingGoalId(null);
    setName("");
    setTargetAmount("1000000");
    setCurrentAmount("0");
    setTargetDate("");
    setColor("#0F766E");
    setCurrency("IDR");
    setErr(null);
    setShowForm(true);
  };

  const openEditGoal = (g: GoalItem) => {
    setEditingGoalId(g.id);
    setName(g.name);
    setTargetAmount(String(g.target_amount));
    setCurrentAmount(String(g.current_amount));
    setTargetDate(g.target_date || "");
    setColor(g.color || "#0F766E");
    setCurrency(g.currency || "IDR");
    setErr(null);
    setShowForm(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      if (editingGoalId !== null) {
        await updateGoalApi(editingGoalId, {
          name: name.trim(),
          target_amount: Number(targetAmount),
          current_amount: Number(currentAmount || 0),
          target_date: targetDate || null,
          color,
          currency,
        });
        notifyFeedback("success", "Goal diperbarui.");
      } else {
        await createGoalApi({
          name: name.trim(),
          target_amount: Number(targetAmount),
          current_amount: Number(currentAmount || 0),
          target_date: targetDate || null,
          color,
          currency,
          account_id: accountId || 1,
        });
        notifyFeedback("success", "Goal baru berhasil dibuat.");
      }
      setName("");
      setTargetAmount("1000000");
      setCurrentAmount("0");
      setTargetDate("");
      setEditingGoalId(null);
      setShowForm(false);
      await load();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menyimpan goal.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleContribute = async (goalId: number) => {
    const val = Number(contribMap[goalId] || 0);
    if (!val || val <= 0) return;
    const recordTx = Boolean(useWalletDeposit[goalId]);
    const chosenWallet = depositWalletMap[goalId] || wallets[0]?.name || "";
    if (recordTx && !chosenWallet) {
      notifyFeedback("error", "Pilih Dompet terlebih dahulu.");
      return;
    }
    setErr(null);
    try {
      const updated = await contributeGoalApi(goalId, val, {
        wallet_name: recordTx ? chosenWallet : undefined,
        record_transaction: recordTx,
      });
      setContribMap((prev) => ({ ...prev, [goalId]: "" }));
      if (updated.transaction_recorded) {
        onTransactionRecorded?.();
      }
      const okMsg =
        updated.status === "ACHIEVED"
          ? `Selamat! Goal "${updated.name}" tercapai.`
          : updated.transaction_recorded
          ? `Saldo goal "${updated.name}" bertambah ${formatIDR(val)} dari Dompet ${chosenWallet}.`
          : `Saldo goal "${updated.name}" bertambah ${formatIDR(val)}.`;
      setMsg(okMsg);
      notifyFeedback("success", okMsg);
      await load();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menambah tabungan goal.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleDelete = (goalId: number) => {
    setPendingDeleteGoalId(goalId);
  };

  const confirmDeleteGoal = async () => {
    if (pendingDeleteGoalId === null) return;
    const id = pendingDeleteGoalId;
    setPendingDeleteGoalId(null);
    try {
      await deleteGoalApi(id);
      notifyFeedback("success", "Goal berhasil dihapus.");
      await load();
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menghapus goal.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  if (walletPickerGoalId !== null) {
    const selectedName = depositWalletMap[walletPickerGoalId] || wallets[0]?.name || "";
    return (
      <WalletPickerPage
        title="Pilih Dompet Sumber Tabungan"
        wallets={wallets}
        selectedWallet={selectedName}
        onSelect={(wName) => {
          setDepositWalletMap((prev) => ({ ...prev, [walletPickerGoalId]: wName }));
          setUseWalletDeposit((prev) => ({ ...prev, [walletPickerGoalId]: true }));
          setWalletPickerGoalId(null);
        }}
        onBack={() => setWalletPickerGoalId(null)}
      />
    );
  }

  if (showForm) {
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <button
          type="button"
          onClick={() => setShowForm(false)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Kembali
        </button>

        {err && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
            {err}
          </div>
        )}

        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <h2 className="text-base font-bold text-slate-900">
            {editingGoalId !== null ? "Edit Goal" : "Tambah Goal Baru"}
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-xs font-semibold text-slate-700">Name</label>
              <input
                value={name}
                maxLength={50}
                onChange={(e) => setName(e.target.value)}
                placeholder="Contoh: Dana Darurat"
                className="mt-0.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700">Target Amount</label>
              <CurrencyInput
                value={targetAmount}
                onValueChange={setTargetAmount}
                className="mt-0.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700">Saldo Awal Goal</label>
              <CurrencyInput
                value={currentAmount}
                onValueChange={setCurrentAmount}
                className="mt-0.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs font-semibold text-slate-700">Target Date</label>
                <input
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700">Currency</label>
                <input
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                />
              </div>
            </div>
          </div>

          <ColorPickerPanel value={color} onChange={setColor} label="Warna Goal" />

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
            >
              Batal
            </button>
            <button
              type="submit"
              className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800"
            >
              Simpan Goal
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <Target className="h-5 w-5 text-teal-700" />
          <h2 className="text-base font-bold text-slate-900">Goals</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilter("ONGOING")}
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              filter === "ONGOING"
                ? "bg-teal-700 text-white"
                : "bg-slate-100 text-slate-700"
            }`}
          >
            ONGOING
          </button>
          <button
            type="button"
            onClick={() => setFilter("ACHIEVED")}
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              filter === "ACHIEVED"
                ? "bg-emerald-700 text-white"
                : "bg-slate-100 text-slate-700"
            }`}
          >
            ACHIEVE
          </button>
          <button
            type="button"
            onClick={openCreateGoal}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Goal Baru
          </button>
        </div>
      </div>

      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
          {err}
        </div>
      )}

      {refreshing && goals.length > 0 && (
        <PageLoadingBanner label="Memperbarui goal..." />
      )}
      {initialLoading && goals.length === 0 ? (
        <PageLoadingSkeleton label="Memuat goal..." count={2} columnsClass="md:grid-cols-2" />
      ) : goals.length === 0 ? (
        <EmptyState
          icon={<Target className="h-7 w-7" />}
          title={filter === "ONGOING" ? "Belum Ada Goal Aktif" : "Belum Ada Goal Tercapai"}
          description={
            filter === "ONGOING"
              ? "Buat target tabungan pertama untuk akun ini dan pantau progresnya."
              : "Goal yang sudah mencapai 100% akan tampil di sini."
          }
          actionLabel={filter === "ONGOING" ? "Goal Baru" : undefined}
          onAction={filter === "ONGOING" ? openCreateGoal : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {goals.map((g) => (
            <div
              key={g.id}
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <div className="flex items-center gap-3.5">
                <CircularProgress pct={g.progress_pct} color={g.color} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate text-sm font-bold text-slate-900">{g.name}</h3>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditGoal(g)}
                        title="Edit goal"
                        aria-label="Edit goal"
                        className="rounded p-0.5 text-slate-400 hover:text-teal-700"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(g.id)}
                        title="Hapus goal"
                        aria-label="Hapus goal"
                        className="rounded p-0.5 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xs font-semibold text-slate-700">
                    {formatIDR(g.current_amount)} / {formatIDR(g.target_amount)}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    {g.status === "ACHIEVED" ? (
                      <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Tercapai
                      </span>
                    ) : (
                      <span>{formatIDR(g.remaining_amount)} left</span>
                    )}
                    {g.target_date && <span>· Target {g.target_date}</span>}
                  </div>
                </div>
              </div>

              {g.status === "ONGOING" && (
                <div className="space-y-2">
                  <div className="flex gap-1.5">
                    <CurrencyInput
                      value={contribMap[g.id] || ""}
                      onValueChange={(raw) =>
                        setContribMap((prev) => ({ ...prev, [g.id]: raw }))
                      }
                      placeholder="Tambah tabungan (Rp)"
                      className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => handleContribute(g.id)}
                      className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                    >
                      + Tabung
                    </button>
                  </div>
                  {wallets.length > 0 && (() => {
                    const linkOn = Boolean(useWalletDeposit[g.id]);
                    const chosenName = depositWalletMap[g.id] || wallets[0].name;
                    const chosenObj = wallets.find((w) => w.name === chosenName) || wallets[0];
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-600">
                          <input
                            type="checkbox"
                            checked={linkOn}
                            onChange={(e) =>
                              setUseWalletDeposit((prev) => ({
                                ...prev,
                                [g.id]: e.target.checked,
                              }))
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                          />
                          <span>Potong dari Dompet</span>
                        </label>
                        {linkOn && (
                          <button
                            type="button"
                            onClick={() => setWalletPickerGoalId(g.id)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-100"
                          >
                            <span
                              className="flex h-4 w-4 items-center justify-center rounded-full text-white"
                              style={{ backgroundColor: chosenObj.color || "#0F766E" }}
                            >
                              <WalletIcon icon={chosenObj.icon || "wallet"} className="h-2.5 w-2.5" />
                            </span>
                            <span>{chosenObj.name}</span>
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pendingDeleteGoalId !== null}
        title="Hapus Goal?"
        description="Goal ini akan dihapus permanen. Lanjutkan?"
        confirmLabel="Hapus"
        danger
        onConfirm={confirmDeleteGoal}
        onCancel={() => setPendingDeleteGoalId(null)}
      />
    </div>
  );
};
