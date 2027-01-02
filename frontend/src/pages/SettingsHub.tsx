import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BellRing,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  HandCoins,
  KeyRound,
  LogOut,
  Pencil,
  PieChart,
  Plus,
  Sparkles,
  Tag,
  Target,
  Trash2,
  UploadCloud,
  Users,
  Wallet,
  X,
} from "lucide-react";
import {
  AccountItem,
  createAccountApi,
  deleteAccountApi,
  MAX_ACCOUNTS_PER_USER,
  Preferences,
  reorderAccountsApi,
  resetFinancialDataApi,
  savePreferences,
  updateAccountApi,
} from "../lib/api";
import { useTheme } from "../lib/theme";
import { ACCENT_PRESETS } from "../lib/accent";
import { notifyFeedback } from "../lib/feedback";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { OptionSelect } from "../components/OptionSelect";

interface SettingsHubProps {
  accounts: AccountItem[];
  onAccountsChange: (next: AccountItem[]) => void;
  preferences: Preferences;
  onPreferencesChange: (next: Preferences) => void;
  onNavigate: (tab: string) => void;
  authRequired?: boolean;
  authMode?: string;
  activeAccountId?: number | null;
  currentUsername?: string;
  onLogout?: () => void;
  onDataReset?: () => void | Promise<void>;
}

const MANAGEMENT_ITEMS = [
  { id: "account", label: "Password / PIN", icon: KeyRound },
  { id: "wallets", label: "Dompet", icon: Wallet },
  { id: "categories", label: "Kategori", icon: Tag },
  { id: "budgets", label: "Budget", icon: PieChart },
  { id: "goals", label: "Goal", icon: Target },
  { id: "debts", label: "Debt", icon: HandCoins },
  { id: "bills", label: "Recurring", icon: BellRing },
  { id: "insights", label: "Insights", icon: Sparkles },
  { id: "import", label: "Impor & OCR", icon: UploadCloud },
  { id: "export", label: "Export & Backup", icon: Download },
] as const;

export const SettingsHub: React.FC<SettingsHubProps> = ({
  accounts,
  onAccountsChange,
  preferences,
  onPreferencesChange,
  onNavigate,
  authRequired = false,
  authMode = "none",
  activeAccountId = null,
  currentUsername,
  onLogout,
  onDataReset,
}) => {
  const { isDark, toggleTheme, accent, setAccent } = useTheme();
  const [newAccName, setNewAccName] = useState("");
  const [editingAccId, setEditingAccId] = useState<number | null>(null);
  const [editingAccName, setEditingAccName] = useState("");
  const [openSections, setOpenSections] = useState({
    management: true,
    account: true,
    balance: true,
    config: true,
    reset: true,
  });
  const [resetScope, setResetScope] = useState<"account" | "all">("account");
  const [resetAllEntities, setResetAllEntities] = useState(false);
  const [resetTxOnly, setResetTxOnly] = useState(true);
  const [resetBalances, setResetBalances] = useState(true);
  const [resetSecret, setResetSecret] = useState("");
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pendingDeleteAcc, setPendingDeleteAcc] = useState<AccountItem | null>(null);

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleRenameAccount = async (accId: number) => {
    const clean = editingAccName.trim();
    if (!clean) return;
    setErr(null);
    try {
      const next = await updateAccountApi(accId, { name: clean });
      onAccountsChange(next);
      setEditingAccId(null);
      setEditingAccName("");
      notifyFeedback("success", "Nama akun diperbarui.");
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal mengubah nama akun.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const patchPref = async (patch: Partial<Preferences>) => {
    setErr(null);
    try {
      const updated = await savePreferences(patch);
      onPreferencesChange(updated);
      setMsg("Pengaturan tersimpan.");
      notifyFeedback("success", "Pengaturan tersimpan.");
      setTimeout(() => setMsg(null), 2000);
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menyimpan pengaturan.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAccName.trim()) return;
    if (accounts.length >= MAX_ACCOUNTS_PER_USER) {
      const limitMsg = `Maksimal ${MAX_ACCOUNTS_PER_USER} akun (1 utama + ${MAX_ACCOUNTS_PER_USER - 1} tambahan).`;
      setErr(limitMsg);
      notifyFeedback("error", limitMsg);
      return;
    }
    setErr(null);
    try {
      const next = await createAccountApi(newAccName.trim());
      onAccountsChange(next);
      notifyFeedback("success", `Akun "${newAccName.trim()}" berhasil ditambahkan.`);
      setNewAccName("");
    } catch (e) {
      const eMsg = e instanceof Error ? e.message : "Gagal menambah akun.";
      setErr(eMsg);
      notifyFeedback("error", eMsg);
    }
  };

  const handleMoveAccount = async (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= accounts.length) return;
    const copy = [...accounts];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    const next = await reorderAccountsApi(copy.map((a) => a.id));
    onAccountsChange(next);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
          {err}
        </div>
      )}

      {/* Management Shortcuts */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <button
          type="button"
          onClick={() => toggleSection("management")}
          aria-expanded={openSections.management}
          className="flex w-full items-center justify-between text-left"
        >
          <h2 className="text-sm font-bold text-slate-900">Management</h2>
          {openSections.management ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>
        {openSections.management && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
          {MANAGEMENT_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2 py-3 text-xs font-semibold text-slate-800 hover:border-teal-400 hover:bg-teal-50"
            >
              <Icon className="h-5 w-5 text-teal-700" />
              <span className="text-center leading-tight">{label}</span>
            </button>
          ))}
        </div>
        )}
      </section>

      {/* Multi-Account Management */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <button
          type="button"
          onClick={() => toggleSection("account")}
          aria-expanded={openSections.account}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-bold text-slate-900">Account</h2>
          </div>
          {openSections.account ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {openSections.account && (
        <div className="mt-3 space-y-3">
        <div className="text-[11px] font-medium text-slate-500">
          {accounts.length}/{MAX_ACCOUNTS_PER_USER} akun digunakan (maks. 1 utama + {MAX_ACCOUNTS_PER_USER - 1} tambahan)
        </div>
        <form onSubmit={handleAddAccount} className="flex gap-2">
          <input
            value={newAccName}
            maxLength={50}
            disabled={accounts.length >= MAX_ACCOUNTS_PER_USER}
            onChange={(e) => setNewAccName(e.target.value)}
            placeholder={
              accounts.length >= MAX_ACCOUNTS_PER_USER
                ? `Batas ${MAX_ACCOUNTS_PER_USER} akun tercapai`
                : "Nama akun baru"
            }
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={accounts.length >= MAX_ACCOUNTS_PER_USER}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Tambah
          </button>
        </form>

        <div className="divide-y divide-slate-100">
          {accounts.map((acc, idx) => (
            <div key={acc.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
              {editingAccId === acc.id ? (
                <div className="flex flex-1 items-center gap-1.5">
                  <input
                    autoFocus
                    value={editingAccName}
                    maxLength={50}
                    onChange={(e) => setEditingAccName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleRenameAccount(acc.id);
                      } else if (e.key === "Escape") {
                        setEditingAccId(null);
                      }
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-teal-500 px-2.5 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleRenameAccount(acc.id)}
                    aria-label="Simpan nama akun"
                    className="rounded border border-teal-600 bg-teal-700 p-1 text-white"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingAccId(null)}
                    aria-label="Batal ubah nama"
                    className="rounded border border-slate-300 p-1 text-slate-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-900">{acc.name}</span>
                {acc.is_default && (
                  <span className="rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-800">
                    Default
                  </span>
                )}
              </div>
              )}
              {editingAccId !== acc.id && (
              <div className="flex items-center gap-1">
                {!acc.is_default && (
                  <button
                    type="button"
                    onClick={async () => {
                      const next = await updateAccountApi(acc.id, { is_default: true });
                      onAccountsChange(next);
                    }}
                    className="rounded border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-700"
                  >
                    Jadikan Default
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEditingAccId(acc.id);
                    setEditingAccName(acc.name);
                  }}
                  aria-label="Ubah nama akun"
                  title="Ubah nama akun"
                  className="rounded border border-slate-200 p-1 text-slate-600 hover:text-teal-700"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleMoveAccount(idx, -1)}
                  disabled={idx === 0}
                  className="rounded border border-slate-200 p-1 text-slate-600 disabled:opacity-30"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleMoveAccount(idx, 1)}
                  disabled={idx === accounts.length - 1}
                  className="rounded border border-slate-200 p-1 text-slate-600 disabled:opacity-30"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                {accounts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setPendingDeleteAcc(acc)}
                    className="rounded border border-red-200 p-1 text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              )}
            </div>
          ))}
        </div>
        </div>
        )}
      </section>

      {/* Balance Rules */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <button
          type="button"
          onClick={() => toggleSection("balance")}
          aria-expanded={openSections.balance}
          className="flex w-full items-center justify-between text-left"
        >
          <h2 className="text-sm font-bold text-slate-900">Aturan Saldo</h2>
          {openSections.balance ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {openSections.balance && (
        <div className="mt-3 space-y-2.5">
        <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-xs font-bold text-slate-900">Carry over</div>
          <input
            type="checkbox"
            checked={preferences.carry_over}
            onChange={(e) => patchPref({ carry_over: e.target.checked })}
            className="h-4 w-4 rounded border-slate-300 text-teal-700"
          />
        </label>

        <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-xs font-bold text-slate-900">Ignore future balance</div>
          <input
            type="checkbox"
            checked={preferences.ignore_future_balance}
            onChange={(e) => patchPref({ ignore_future_balance: e.target.checked })}
            className="h-4 w-4 rounded border-slate-300 text-teal-700"
          />
        </label>
        </div>
        )}
      </section>

      {/* Configuration */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <button
          type="button"
          onClick={() => toggleSection("config")}
          aria-expanded={openSections.config}
          className="flex w-full items-center justify-between text-left"
        >
          <h2 className="text-sm font-bold text-slate-900">Configuration</h2>
          {openSections.config ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {openSections.config && (
        <div className="mt-3 space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="text-xs font-semibold text-slate-700">First day of week</label>
            <OptionSelect
              value={preferences.first_day_of_week}
              onChange={(val) =>
                patchPref({ first_day_of_week: val as "Monday" | "Sunday" })
              }
              options={[
                { value: "Monday", label: "Monday" },
                { value: "Sunday", label: "Sunday" },
              ]}
              title="First day of week"
              className="mt-0.5 w-full"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700">First day of month</label>
            <OptionSelect
              value={String(preferences.first_day_of_month)}
              onChange={(val) => patchPref({ first_day_of_month: Number(val) })}
              options={Array.from({ length: 28 }, (_, i) => ({
                value: String(i + 1),
                label: `Tanggal ${i + 1}`,
              }))}
              title="First day of month"
              className="mt-0.5 w-full"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700">Startup screen</label>
            <OptionSelect
              value={preferences.startup_screen}
              onChange={(val) => patchPref({ startup_screen: val })}
              options={[
                { value: "transaction", label: "Transaction" },
                { value: "calendar", label: "Calendar" },
                { value: "statistic", label: "Statistic" },
                { value: "wallets", label: "Dompet" },
              ]}
              title="Startup screen"
              className="mt-0.5 w-full"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700">Language</label>
            <OptionSelect
              value={preferences.language}
              onChange={(val) => patchPref({ language: val as "id" | "en" })}
              options={[
                { value: "id", label: "Indonesia" },
                { value: "en", label: "English" },
              ]}
              title="Language"
              className="mt-0.5 w-full"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700">Keyboard zero settings</label>
            <OptionSelect
              value={preferences.keyboard_zero_mode}
              onChange={(val) =>
                patchPref({ keyboard_zero_mode: val as "none" | "000" })
              }
              options={[
                { value: "none", label: "Standar" },
                { value: "000", label: "3 digits - 000 (+000 button)" },
              ]}
              title="Keyboard zero settings"
              className="mt-0.5 w-full"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700">Currency & Format</label>
            <div className="mt-0.5 flex gap-2">
              <input
                value={preferences.currency}
                onChange={(e) =>
                  onPreferencesChange({ ...preferences, currency: e.target.value.toUpperCase() })
                }
                onBlur={() => patchPref({ currency: preferences.currency })}
                className="w-20 rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              />
              <OptionSelect
                value={preferences.currency_format}
                onChange={(val) => patchPref({ currency_format: val })}
                options={[
                  { value: "Rp 1.000.000", label: "Rp 1.000.000" },
                  { value: "Rp 1,000,000", label: "Rp 1,000,000" },
                  { value: "IDR 1.000.000", label: "IDR 1.000.000" },
                ]}
                title="Currency Format"
                className="flex-1"
              />
            </div>
          </div>

          <div className="sm:col-span-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <span className="text-xs font-semibold text-slate-700">Income color</span>
              <div className="flex items-center gap-1.5">
                {["#059669", "#0F766E", "#16A34A", "#0284C7", "#4F46E5"].map((hex) => {
                  const active = preferences.income_color.toLowerCase() === hex.toLowerCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => patchPref({ income_color: hex })}
                      aria-label={`Income color ${hex}`}
                      className={`h-6 w-6 rounded-full border-2 transition ${
                        active
                          ? "scale-110 border-slate-900 ring-2 ring-slate-300"
                          : "border-white shadow-sm hover:scale-105"
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <span className="text-xs font-semibold text-slate-700">Expense color</span>
              <div className="flex items-center gap-1.5">
                {["#DC2626", "#E11D48", "#EA580C", "#D97706", "#9333EA"].map((hex) => {
                  const active = preferences.expense_color.toLowerCase() === hex.toLowerCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => patchPref({ expense_color: hex })}
                      aria-label={`Expense color ${hex}`}
                      className={`h-6 w-6 rounded-full border-2 transition ${
                        active
                          ? "scale-110 border-slate-900 ring-2 ring-slate-300"
                          : "border-white shadow-sm hover:scale-105"
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <span className="text-xs font-semibold text-slate-700">Warna Aksen Aplikasi</span>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_PRESETS.map((p) => {
                const active = accent === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    title={p.label}
                    aria-label={`Warna aksen ${p.label}`}
                    onClick={() => {
                      setAccent(p.key);
                      patchPref({ accent_color: p.key });
                    }}
                    className={`h-6 w-6 rounded-full border-2 transition ${
                      active
                        ? "scale-110 border-slate-900 ring-2 ring-slate-300"
                        : "border-white shadow-sm hover:scale-105"
                    }`}
                    style={{ backgroundColor: p.swatch }}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={preferences.smart_reminder}
              onChange={(e) => patchPref({ smart_reminder: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-teal-700"
            />
            Smart reminder
          </label>
          <button
            type="button"
            onClick={toggleTheme}
            className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700"
          >
            Theme: {isDark ? "Dark" : "Light"}
          </button>
        </div>
        </div>
        )}
      </section>

      {authRequired && onLogout && (
        <section className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Sesi Pengguna</h2>
            {currentUsername && (
              <p className="text-xs text-slate-500">{currentUsername}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Keluar</span>
          </button>
        </section>
      )}

      {/* Reset Data */}
      <section className="rounded-xl border border-red-200 bg-white p-4 shadow-sm">
        <button
          type="button"
          onClick={() => toggleSection("reset")}
          aria-expanded={openSections.reset}
          className="flex w-full items-center justify-between text-left"
        >
          <h2 className="text-sm font-bold text-red-700">Reset Data</h2>
          {openSections.reset ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {openSections.reset && (
          <div className="mt-3 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1">
              <button
                type="button"
                onClick={() => setResetScope("account")}
                className={`rounded-lg py-2 font-semibold transition ${
                  resetScope === "account"
                    ? "bg-red-700 text-white shadow-sm"
                    : "text-slate-600"
                }`}
              >
                Akun Aktif Saja
              </button>
              <button
                type="button"
                onClick={() => setResetScope("all")}
                className={`rounded-lg py-2 font-semibold transition ${
                  resetScope === "all"
                    ? "bg-red-700 text-white shadow-sm"
                    : "text-slate-600"
                }`}
              >
                Semua Data Saya
              </button>
            </div>
            <div className="space-y-2">
              <label className="flex cursor-pointer items-start gap-2 font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={resetAllEntities}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setResetAllEntities(checked);
                    if (checked) {
                      setResetTxOnly(false);
                    }
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-red-700"
                />
                <span>
                  Hapus semua data (termasuk dompet, kategori, recurring, goals, dan debt)
                </span>
              </label>
              <div className="space-y-2">
                <label className="flex cursor-pointer items-start gap-2 font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={resetTxOnly}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setResetTxOnly(checked);
                      if (checked) {
                        setResetAllEntities(false);
                        setResetBalances(true);
                      }
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700"
                  />
                  <span>Hanya hapus data transaksi saja</span>
                </label>
                {resetTxOnly && (
                  <label className="ml-6 flex cursor-pointer items-center gap-2 font-medium text-slate-600">
                    <input
                      type="checkbox"
                      checked={resetBalances}
                      onChange={(e) => setResetBalances(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-teal-700"
                    />
                    <span>Reset saldo awal dompet ke Rp 0</span>
                  </label>
                )}
              </div>
              {resetScope === "account" && resetAllEntities && accounts.length > 1 && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  Kategori, budget, dan debt dipakai bersama lintas akun sehingga hanya terhapus penuh saat memilih &quot;Semua Data Saya&quot;.
                </p>
              )}
            </div>
            {authRequired && (
              <input
                type="password"
                inputMode={authMode === "pin" ? "numeric" : "text"}
                pattern={authMode === "pin" ? "[0-9]*" : undefined}
                autoComplete="off"
                value={resetSecret}
                onChange={(e) =>
                  setResetSecret(
                    authMode === "pin"
                      ? e.target.value.replace(/\D/g, "").slice(0, 12)
                      : e.target.value
                  )
                }
                placeholder={
                  authMode === "pin" ? "Konfirmasi PIN Anda" : "Konfirmasi PIN / Password Anda"
                }
                className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-xs"
              />
            )}
            <button
              type="button"
              disabled={
                resetBusy ||
                (!resetAllEntities && !resetTxOnly) ||
                (authRequired && !resetSecret.trim())
              }
              onClick={() => setConfirmResetOpen(true)}
              className="w-full rounded-lg bg-red-700 py-2 font-semibold text-white hover:bg-red-800 disabled:opacity-50"
            >
              {resetBusy ? "Mereset..." : "Reset Data..."}
            </button>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={confirmResetOpen}
        title={resetScope === "all" ? "Reset Semua Data?" : "Reset Data Akun Aktif?"}
        description={
          resetAllEntities
            ? resetScope === "all"
              ? "Seluruh dompet, kategori, transaksi, anggaran, tagihan rutin, hutang, dan goal milik Anda akan dihapus permanen. Tindakan ini tidak dapat dibatalkan."
              : "Seluruh dompet, transaksi, goal, dan tagihan rutin terkait akun aktif akan dihapus permanen. Tindakan ini tidak dapat dibatalkan."
            : resetScope === "all"
            ? `Seluruh data transaksi Anda akan dihapus permanen${resetBalances ? " dan saldo awal semua dompet di-reset ke Rp 0" : ""}. Tindakan ini tidak dapat dibatalkan.`
            : `Seluruh data transaksi pada akun aktif akan dihapus permanen${resetBalances ? " dan saldo awal dompet akun aktif di-reset ke Rp 0" : ""}. Tindakan ini tidak dapat dibatalkan.`
        }
        confirmLabel="Ya, Reset Data"
        danger
        onConfirm={async () => {
          setConfirmResetOpen(false);
          setResetBusy(true);
          setErr(null);
          try {
            const res = await resetFinancialDataApi({
              scope: resetScope,
              account_id: resetScope === "account" ? activeAccountId : null,
              reset_wallet_balances: resetTxOnly ? resetBalances : false,
              mode: resetAllEntities ? "full" : "transactions_only",
              current_secret: resetSecret.trim(),
            });
            setResetSecret("");
            notifyFeedback(
              "success",
              resetAllEntities
                ? `Semua data direset (${res.counts.deleted_transactions ?? 0} transaksi, ${res.counts.deleted_wallets ?? 0} dompet, ${res.counts.deleted_categories ?? 0} kategori dihapus).`
                : `Data transaksi direset (${res.counts.deleted_transactions ?? 0} transaksi dihapus${resetBalances ? ", saldo awal ke Rp 0" : ""}).`
            );
            await onDataReset?.();
          } catch (e) {
            const eMsg = e instanceof Error ? e.message : "Gagal mereset data.";
            setErr(eMsg);
            notifyFeedback("error", eMsg);
          } finally {
            setResetBusy(false);
          }
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />

      <ConfirmDialog
        open={pendingDeleteAcc !== null}
        title="Hapus Akun?"
        description={
          pendingDeleteAcc
            ? `Hapus akun "${pendingDeleteAcc.name}" beserta seluruh dompet, transaksi, dan goal di dalamnya secara permanen? Tindakan ini tidak dapat dibatalkan.`
            : ""
        }
        confirmLabel="Hapus"
        danger
        onConfirm={async () => {
          if (!pendingDeleteAcc) return;
          const id = pendingDeleteAcc.id;
          setPendingDeleteAcc(null);
          try {
            const next = await deleteAccountApi(id);
            onAccountsChange(next);
          } catch (e) {
            setErr(e instanceof Error ? e.message : "Gagal menghapus akun.");
          }
        }}
        onCancel={() => setPendingDeleteAcc(null)}
      />
    </div>
  );
};
