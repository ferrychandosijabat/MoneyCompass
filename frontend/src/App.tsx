import React, { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  BellRing,
  CalendarDays,
  Check,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  HandCoins,
  LayoutDashboard,
  Loader2,
  Moon,
  PieChart,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Tag,
  Target,
  UploadCloud,
  User,
  Wallet,
  WifiOff,
  Zap,
} from "lucide-react";
import { FeedbackHost } from "./components/FeedbackHost";
import { QuickEntrySheet } from "./components/QuickEntrySheet";
import { notifyFeedback } from "./lib/feedback";
import { useIsFullscreenPage } from "./lib/fullscreen";
import {
  AccountItem,
  apiFetch,
  createAccountApi,
  currentMonthKey,
  fetchAccounts,
  fetchPreferences,
  getApiActiveAccountId,
  MAX_ACCOUNTS_PER_USER,
  Preferences,
  setApiActiveAccountId,
  TransactionRow,
} from "./lib/api";
import { flushOfflineQueue, getOfflineQueue } from "./lib/offlineQueue";
import { useReviewMode } from "./lib/reviewMode";
import { clearSwrCache, readSwrCache, writeSwrCache } from "./lib/swrCache";
import { ThemeProvider, useTheme } from "./lib/theme";
import { Dashboard } from "./pages/Dashboard";
import type { AuthState } from "./pages/Account";
import type { TransactionPageMode } from "./pages/TransactionPage";

const Account = React.lazy(() => import("./pages/Account").then((m) => ({ default: m.Account })));
const Budgets = React.lazy(() => import("./pages/Budgets").then((m) => ({ default: m.Budgets })));
const CalendarView = React.lazy(() =>
  import("./pages/CalendarView").then((m) => ({ default: m.CalendarView }))
);
const CategoriesDashboard = React.lazy(() =>
  import("./pages/CategoriesDashboard").then((m) => ({ default: m.CategoriesDashboard }))
);
const CategoriesWallets = React.lazy(() =>
  import("./pages/CategoriesWallets").then((m) => ({ default: m.CategoriesWallets }))
);
const Debts = React.lazy(() => import("./pages/Debts").then((m) => ({ default: m.Debts })));
const ExportBackup = React.lazy(() =>
  import("./pages/ExportBackup").then((m) => ({ default: m.ExportBackup }))
);
const Goals = React.lazy(() => import("./pages/Goals").then((m) => ({ default: m.Goals })));
const InsightsHub = React.lazy(() =>
  import("./pages/InsightsHub").then((m) => ({ default: m.InsightsHub }))
);
const RecurringBills = React.lazy(() =>
  import("./pages/RecurringBills").then((m) => ({ default: m.RecurringBills }))
);
const SettingsHub = React.lazy(() =>
  import("./pages/SettingsHub").then((m) => ({ default: m.SettingsHub }))
);
const StagingImport = React.lazy(() =>
  import("./pages/StagingImport").then((m) => ({ default: m.StagingImport }))
);
const StatisticView = React.lazy(() =>
  import("./pages/StatisticView").then((m) => ({ default: m.StatisticView }))
);
const TransactionPage = React.lazy(() =>
  import("./pages/TransactionPage").then((m) => ({ default: m.TransactionPage }))
);

const TABS = [
  { id: "dashboard", label: "Transaction", icon: LayoutDashboard },
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "statistic", label: "Statistic", icon: BarChart3 },
  { id: "wallets", label: "Dompet", icon: Wallet },
  { id: "categories", label: "Kategori", icon: Tag },
  { id: "budgets", label: "Budgets", icon: PieChart },
  { id: "goals", label: "Goals", icon: Target },
  { id: "bills", label: "Bills", icon: BellRing },
  { id: "debts", label: "Debts", icon: HandCoins },
  { id: "insights", label: "Insights", icon: Sparkles },
  { id: "import", label: "Impor & OCR", icon: UploadCloud },
  { id: "export", label: "Export & Backup", icon: Download },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "account", label: "Akun", icon: User },
] as const;

const DEFAULT_PREFS: Preferences = {
  carry_over: false,
  ignore_future_balance: false,
  first_day_of_week: "Monday",
  first_day_of_month: 1,
  startup_screen: "transaction",
  language: "id",
  smart_reminder: true,
  income_color: "#059669",
  expense_color: "#DC2626",
  keyboard_zero_mode: "none",
  currency: "IDR",
  currency_format: "Rp 1.000.000",
};

const STAGING_SESSION_KEY = "mc_draft_staging_session";

function AppShell() {
  const { isDark, toggleTheme, setAccent } = useTheme();
  const [reviewMode, setReviewMode] = useReviewMode();
  const [quickOpen, setQuickOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [tab, setTab] = useState<string>("dashboard");
  const [monthKey, setMonthKey] = useState<string>(() => currentMonthKey());
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<number | null>(() =>
    getApiActiveAccountId()
  );
  const [switchingAccountName, setSwitchingAccountName] = useState<string | null>(null);
  const [accMenuOpen, setAccMenuOpen] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [newAccName, setNewAccName] = useState("");
  const [accBusy, setAccBusy] = useState(false);
  const accMenuRef = useRef<HTMLDivElement | null>(null);
  const [preferences, setPreferences] = useState<Preferences>(DEFAULT_PREFS);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [txView, setTxView] = useState<{
    mode: TransactionPageMode;
    tx?: TransactionRow | null;
  } | null>(null);
  const [txRefreshToken, setTxRefreshToken] = useState(0);
  const isChildFullscreen = useIsFullscreenPage();
  const isFullscreen = isChildFullscreen || Boolean(txView);

  const tabHistoryRef = useRef<string[]>([]);
  const lastBackToastAtRef = useRef<number>(0);
  const [showIosInstallHint, setShowIosInstallHint] = useState<boolean>(() => {
    try {
      if (typeof window === "undefined") return false;
      if (localStorage.getItem("mc_ios_install_dismissed") === "1") return false;
      const ua = window.navigator.userAgent || "";
      const isIos =
        /iPad|iPhone|iPod/.test(ua) ||
        (window.navigator.platform === "MacIntel" &&
          window.navigator.maxTouchPoints > 1);
      const isStandalone =
        window.matchMedia?.("(display-mode: standalone)").matches ||
        (window.navigator as { standalone?: boolean }).standalone === true;
      return isIos && !isStandalone;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    setTxView(null);
  }, [tab]);

  const navigateTab = (nextTab: string) => {
    setTxView(null);
    setAddMenuOpen(false);
    setQuickOpen(false);
    if (nextTab !== tab) {
      tabHistoryRef.current.push(tab);
      try {
        window.history.pushState({ mcTab: nextTab }, "");
      } catch {
        // ignore
      }
    }
    setTab(nextTab);
  };

  // Ensure a root history sentinel exists so the first Back at root shows the exit toast
  useEffect(() => {
    try {
      window.history.replaceState({ mcRoot: true }, "");
      window.history.pushState({ mcRootGuard: true }, "");
    } catch {
      // ignore
    }
  }, []);

  // Push history entry when opening overlays/subpages so Android Back button steps back instead of exiting
  useEffect(() => {
    if (txView || quickOpen || addMenuOpen) {
      try {
        window.history.pushState({ mcOverlay: true }, "");
      } catch {
        // ignore
      }
    }
  }, [Boolean(txView), quickOpen, addMenuOpen]);

  useEffect(() => {
    const onPopState = () => {
      if (addMenuOpen) {
        setAddMenuOpen(false);
        return;
      }
      if (quickOpen) {
        setQuickOpen(false);
        setQuickDefaultDate(undefined);
        return;
      }
      if (txView) {
        const txEv = new CustomEvent("mc-tx-back", { cancelable: true });
        const notHandledByTxSub = window.dispatchEvent(txEv);
        if (notHandledByTxSub) {
          setTxView(null);
        }
        return;
      }
      const ev = new CustomEvent("mc-back", { cancelable: true });
      const notHandled = window.dispatchEvent(ev);
      if (!notHandled) return;

      if (tabHistoryRef.current.length > 0) {
        const prevTab = tabHistoryRef.current.pop()!;
        setTab(prevTab);
        return;
      }
      if (tab !== "dashboard") {
        setTab("dashboard");
        return;
      }
      // At root (Transaction): require double-back within 2.2s to exit
      const now = Date.now();
      if (now - lastBackToastAtRef.current < 2200) {
        return;
      }
      lastBackToastAtRef.current = now;
      try {
        window.history.pushState({ mcRootGuard: true }, "");
      } catch {
        // ignore
      }
      notifyFeedback("info", "Tekan kembali sekali lagi untuk keluar aplikasi");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [addMenuOpen, quickOpen, txView, tab]);
  const [quickDefaultDate, setQuickDefaultDate] = useState<string | undefined>(undefined);

  const countPendingItems = () => {
    try {
      const raw = localStorage.getItem(STAGING_SESSION_KEY);
      if (!raw) {
        setPendingCount(0);
        return;
      }
      const parsed = JSON.parse(raw);
      setPendingCount(Array.isArray(parsed.rows) ? parsed.rows.length : 0);
    } catch {
      setPendingCount(0);
    }
  };

  const loadWorkspaceMeta = async () => {
    const cachedAccs = readSwrCache<AccountItem[]>("meta_accounts");
    if (cachedAccs && cachedAccs.length > 0) {
      setAccounts((prev) => (prev.length > 0 ? prev : cachedAccs));
      const defCached = cachedAccs.find((a) => a.is_default) || cachedAccs[0];
      setActiveAccountId((prev) =>
        prev !== null && cachedAccs.some((a) => a.id === prev) ? prev : defCached.id
      );
    }
    const cachedPrefs = readSwrCache<Preferences>("meta_prefs");
    if (cachedPrefs) {
      setPreferences((prev) => prev || cachedPrefs);
    }
    try {
      const [accs, prefs] = await Promise.all([fetchAccounts(), fetchPreferences()]);
      writeSwrCache("meta_accounts", accs);
      writeSwrCache("meta_prefs", prefs);
      setAccounts(accs);
      if (accs.length > 0) {
        const defAcc = accs.find((a) => a.is_default) || accs[0];
        setActiveAccountId((prev) => {
          const nextId = prev !== null && accs.some((a) => a.id === prev) ? prev : defAcc.id;
          setApiActiveAccountId(nextId);
          return nextId;
        });
      }
      setPreferences(prefs);
      if (prefs.accent_color) {
        setAccent(prefs.accent_color);
      }
      if (prefs.startup_screen && prefs.startup_screen !== "transaction") {
        const mapped = prefs.startup_screen === "dashboard" ? "dashboard" : prefs.startup_screen;
        if (["calendar", "statistic", "wallets"].includes(mapped)) {
          setTab((curr) => (curr === "dashboard" ? mapped : curr));
        }
      }
    } catch {
      // ignore if unauthenticated
    }
  };

  const [authState, setAuthState] = useState<AuthState>({
    auth_required: false,
    authenticated: true,
    auth_mode: "none",
    source: "none",
    multi_user: false,
    allow_register: true,
    invite_code_required: false,
    current_user: null,
  });
  const authRequired = authState.auth_required;
  const authenticated = authState.authenticated;
  const [authTab, setAuthTab] = useState<"login" | "register">("login");
  const [loginUsername, setLoginUsername] = useState("");
  const [pin, setPin] = useState("");
  const [regUsername, setRegUsername] = useState("");
  const [regDisplayName, setRegDisplayName] = useState("");
  const [regMode, setRegMode] = useState<"pin" | "password">("pin");
  const [regSecret, setRegSecret] = useState("");
  const [regInviteCode, setRegInviteCode] = useState("");
  const [showLoginSecret, setShowLoginSecret] = useState(false);
  const [showRegSecret, setShowRegSecret] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [queueCount, setQueueCount] = useState<number>(() => getOfflineQueue().length);

  const checkAuth = async () => {
    try {
      const st = await apiFetch<Partial<AuthState>>("/api/auth/status");
      setAuthState({
        auth_required: Boolean(st.auth_required),
        authenticated: st.authenticated !== false,
        auth_mode: (st.auth_mode as AuthState["auth_mode"]) || "none",
        source: (st.source as AuthState["source"]) || "none",
        multi_user: Boolean(st.multi_user),
        allow_register: st.allow_register !== false,
        invite_code_required: Boolean(st.invite_code_required),
        current_user: st.current_user ?? null,
      });
      setIsOnline(true);
    } catch {
      setIsOnline(false);
    }
  };

  const tryFlushQueue = async () => {
    const res = await flushOfflineQueue();
    setQueueCount(res.remaining);
    if (res.synced > 0) {
      notifyFeedback("success", `${res.synced} transaksi offline berhasil disinkronkan!`);
    }
    if (res.authRequired) {
      await checkAuth();
    }
  };

  useEffect(() => {
    checkAuth();
    countPendingItems();
    const syncQueueBadge = () => setQueueCount(getOfflineQueue().length);
    const onStagingUpdated = () => countPendingItems();
    const onOnline = () => {
      setIsOnline(true);
      tryFlushQueue();
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener("mc-offline-queue-updated", syncQueueBadge);
    window.addEventListener("mc-staging-updated", onStagingUpdated);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    const timer = window.setInterval(() => {
      if (navigator.onLine) {
        apiFetch("/api/health")
          .then(() => {
            setIsOnline(true);
            if (getOfflineQueue().length > 0) {
              tryFlushQueue();
            }
          })
          .catch(() => setIsOnline(false));
      }
    }, 30000);

    return () => {
      window.removeEventListener("mc-offline-queue-updated", syncQueueBadge);
      window.removeEventListener("mc-staging-updated", onStagingUpdated);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (authenticated) {
      loadWorkspaceMeta();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated]);

  useEffect(() => {
    if (!accMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (accMenuRef.current && !accMenuRef.current.contains(e.target as Node)) {
        setAccMenuOpen(false);
        setAddingAccount(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [accMenuOpen]);

  const handleQuickCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newAccName.trim();
    if (!clean) return;
    setAccBusy(true);
    try {
      const next = await createAccountApi(clean);
      setAccounts(next);
      const created = next.find((a) => a.name.toLowerCase() === clean.toLowerCase());
      if (created) {
        setSwitchingAccountName(created.name);
        clearSwrCache();
        setApiActiveAccountId(created.id);
        setActiveAccountId(created.id);
        setTxView(null);
        setTxRefreshToken((n) => n + 1);
        window.setTimeout(() => setSwitchingAccountName(null), 450);
      }
      setNewAccName("");
      setAddingAccount(false);
      setAccMenuOpen(false);
      notifyFeedback("success", `Akun "${clean}" berhasil ditambahkan.`);
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal menambah akun."
      );
    } finally {
      setAccBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthErr(null);
    setAuthBusy(true);
    try {
      // Exchange username + PIN/token for HttpOnly session cookie (never store token in URL or localStorage)
      await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: loginUsername.trim(),
          token: pin,
        }),
      });
      localStorage.removeItem("lokafin_token");
      setPin("");
      setTxRefreshToken((n) => n + 1);
      await checkAuth();
      await tryFlushQueue();
    } catch (err) {
      setAuthErr(err instanceof Error ? err.message : "Username atau PIN/Password salah.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthErr(null);
    setAuthBusy(true);
    try {
      await apiFetch("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          username: regUsername.trim(),
          display_name: regDisplayName.trim(),
          mode: regMode,
          secret: regSecret.trim(),
          invite_code: regInviteCode.trim(),
        }),
      });
      localStorage.removeItem("lokafin_token");
      setRegUsername("");
      setRegDisplayName("");
      setRegSecret("");
      setRegInviteCode("");
      setAuthTab("login");
      setTxRefreshToken((n) => n + 1);
      await checkAuth();
      await tryFlushQueue();
    } catch (err) {
      setAuthErr(err instanceof Error ? err.message : "Gagal membuat akun baru.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    localStorage.removeItem("lokafin_token");
    clearSwrCache();
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    await checkAuth();
  };

  if (authRequired && !authenticated) {
    const canSelfRegister = authState.allow_register !== false;
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
        <div className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-md">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <img
                src="/icons/icon-192.png"
                alt="Money Compass"
                className="h-9 w-9 rounded-lg object-cover"
              />
              <h1 className="text-xl font-bold text-slate-900">Money Compass</h1>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap"}
              className="rounded-lg border border-slate-300 bg-slate-50 p-2 text-slate-700 hover:bg-slate-100"
            >
              {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>

          {canSelfRegister && (
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthTab("login");
                  setAuthErr(null);
                }}
                className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
                  authTab === "login"
                    ? "bg-teal-700 text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Masuk
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab("register");
                  setAuthErr(null);
                }}
                className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
                  authTab === "register"
                    ? "bg-teal-700 text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Daftar Akun Baru
              </button>
            </div>
          )}

          {authErr && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
              {authErr}
            </div>
          )}

          {!canSelfRegister || authTab === "login" ? (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <p className="text-sm text-slate-600">
                {authState.multi_user
                  ? "Masukkan username dan PIN/password Anda."
                  : authState.auth_mode === "pin"
                  ? "Masukkan PIN untuk membuka Money Compass."
                  : "Masukkan password untuk membuka Money Compass."}
              </p>
              {authState.multi_user && (
                <input
                  type="text"
                  value={loginUsername}
                  onChange={(e) =>
                    setLoginUsername(e.target.value.toLowerCase().replace(/\s+/g, ""))
                  }
                  placeholder="Username (mis. johndoe)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
                  required
                />
              )}
              <div className="relative">
                <input
                  type={showLoginSecret ? "text" : "password"}
                  inputMode={!authState.multi_user && authState.auth_mode === "pin" ? "numeric" : "text"}
                  pattern={!authState.multi_user && authState.auth_mode === "pin" ? "[0-9]*" : undefined}
                  autoComplete="off"
                  value={pin}
                  onChange={(e) =>
                    setPin(
                      !authState.multi_user && authState.auth_mode === "pin"
                        ? e.target.value.replace(/\D/g, "").slice(0, 12)
                        : e.target.value
                    )
                  }
                  placeholder={
                    authState.multi_user
                      ? "PIN / Password"
                      : authState.auth_mode === "pin"
                      ? "PIN"
                      : "Password"
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 pr-10 text-sm"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowLoginSecret((v) => !v)}
                  aria-label={showLoginSecret ? "Sembunyikan sandi" : "Tampilkan sandi"}
                  title={showLoginSecret ? "Sembunyikan" : "Tampilkan"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-slate-800"
                >
                  {showLoginSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <button
                type="submit"
                disabled={authBusy}
                className="w-full rounded-lg bg-teal-700 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                {authBusy ? "Memproses..." : "Masuk"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleRegister} className="space-y-3">
              <p className="text-xs text-slate-600">
                Buat akun baru dengan ruang data kosong milik Anda sendiri (terpisah dari pengguna lain).
              </p>
              <input
                type="text"
                value={regUsername}
                onChange={(e) =>
                  setRegUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""))
                }
                placeholder="Username (huruf kecil, min. 2 karakter)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
              <input
                type="text"
                value={regDisplayName}
                onChange={(e) => setRegDisplayName(e.target.value)}
                placeholder="Nama Tampilan (opsional, mis. John Doe)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRegMode("pin");
                    setRegSecret((s) => s.replace(/\D/g, "").slice(0, 12));
                  }}
                  className={`rounded-lg border py-2 text-xs font-semibold ${
                    regMode === "pin"
                      ? "border-teal-600 bg-teal-50 text-teal-800"
                      : "border-slate-300 text-slate-600"
                  }`}
                >
                  PIN Angka
                </button>
                <button
                  type="button"
                  onClick={() => setRegMode("password")}
                  className={`rounded-lg border py-2 text-xs font-semibold ${
                    regMode === "password"
                      ? "border-teal-600 bg-teal-50 text-teal-800"
                      : "border-slate-300 text-slate-600"
                  }`}
                >
                  Password
                </button>
              </div>
              <div className="relative">
                <input
                  type={showRegSecret ? "text" : "password"}
                  inputMode={regMode === "pin" ? "numeric" : "text"}
                  pattern={regMode === "pin" ? "[0-9]*" : undefined}
                  autoComplete="off"
                  value={regSecret}
                  onChange={(e) =>
                    setRegSecret(
                      regMode === "pin"
                        ? e.target.value.replace(/\D/g, "").slice(0, 12)
                        : e.target.value
                    )
                  }
                  placeholder={
                    regMode === "pin" ? "Buat PIN (4-12 digit)" : "Buat Password (min. 4 karakter)"
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 text-sm"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowRegSecret((v) => !v)}
                  aria-label={showRegSecret ? "Sembunyikan sandi" : "Tampilkan sandi"}
                  title={showRegSecret ? "Sembunyikan" : "Tampilkan"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-slate-800"
                >
                  {showRegSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {authState.invite_code_required && (
                <input
                  type="text"
                  value={regInviteCode}
                  onChange={(e) => setRegInviteCode(e.target.value)}
                  placeholder="Kode Undangan (Invite Code)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  required
                />
              )}
              <button
                type="submit"
                disabled={authBusy}
                className="w-full rounded-lg bg-teal-700 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                {authBusy ? "Membuat Akun..." : "Buat Akun & Masuk"}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-x-clip bg-slate-50 text-slate-900">
      {!isFullscreen && (
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => navigateTab("dashboard")}
              title="Ke Menu Transaction"
              aria-label="Ke Menu Transaction"
              className="flex min-w-0 items-center gap-2 rounded-lg text-left transition hover:opacity-85 active:scale-[0.99] sm:gap-2.5"
            >
              <img
                src="/icons/icon-192.png"
                alt="Money Compass"
                className="h-8 w-8 shrink-0 rounded-lg object-cover sm:h-9 sm:w-9"
              />
              <h1 className="truncate text-sm font-bold leading-tight text-slate-900 sm:text-base">
                Money Compass
              </h1>
            </button>
            <div className="shrink-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                {accounts.length > 0 && (
                  <div ref={accMenuRef} className="relative">
                    <button
                      type="button"
                      aria-label="Pilih akun aktif"
                      aria-expanded={accMenuOpen}
                      onClick={() => {
                        setAccMenuOpen((v) => !v);
                        setAddingAccount(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 sm:px-2.5"
                    >
                      <span className="max-w-[5.25rem] truncate sm:max-w-[7.5rem]">
                        {accounts.find((a) => a.id === activeAccountId)?.name || accounts[0].name}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    </button>

                    {accMenuOpen && (
                      <div className="absolute right-0 top-full z-40 mt-1.5 w-56 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg md:left-0 md:right-auto">
                        <div className="max-h-52 space-y-0.5 overflow-y-auto">
                          {accounts.map((a) => {
                            const isActive = a.id === activeAccountId;
                            return (
                              <button
                                key={a.id}
                                type="button"
                                onClick={() => {
                                  setAccMenuOpen(false);
                                  setAddingAccount(false);
                                  if (a.id === activeAccountId) return;
                                  setSwitchingAccountName(a.name);
                                  clearSwrCache();
                                  setApiActiveAccountId(a.id);
                                  setActiveAccountId(a.id);
                                  setTxView(null);
                                  setTxRefreshToken((n) => n + 1);
                                  window.setTimeout(() => setSwitchingAccountName(null), 450);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold ${
                                  isActive
                                    ? "bg-teal-50 text-teal-800"
                                    : "text-slate-700 hover:bg-slate-100"
                                }`}
                              >
                                <span className="truncate">{a.name}</span>
                                {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-teal-700" />}
                              </button>
                            );
                          })}
                        </div>

                        <div className="my-1 border-t border-slate-100" />

                        {accounts.length >= MAX_ACCOUNTS_PER_USER ? (
                          <div className="px-2.5 py-2 text-[11px] font-medium text-slate-500">
                            Maksimal {MAX_ACCOUNTS_PER_USER} akun ({accounts.length}/{MAX_ACCOUNTS_PER_USER})
                          </div>
                        ) : !addingAccount ? (
                          <button
                            type="button"
                            onClick={() => {
                              setAddingAccount(true);
                              setNewAccName("");
                            }}
                            className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-teal-700 hover:bg-teal-50"
                          >
                            <Plus className="h-3.5 w-3.5 shrink-0" />
                            <span>Tambah Akun</span>
                          </button>
                        ) : (
                          <form onSubmit={handleQuickCreateAccount} className="space-y-1.5 p-1">
                            <input
                              type="text"
                              autoFocus
                              value={newAccName}
                              onChange={(e) => setNewAccName(e.target.value)}
                              placeholder="Nama akun baru..."
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                              required
                            />
                            <div className="flex justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setAddingAccount(false)}
                                className="rounded-lg border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                              >
                                Batal
                              </button>
                              <button
                                type="submit"
                                disabled={accBusy}
                                className="rounded-lg bg-teal-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                              >
                                {accBusy ? "..." : "Simpan"}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
              {(!isOnline || queueCount > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    if (isOnline && queueCount > 0) tryFlushQueue();
                  }}
                  title={
                    isOnline
                      ? "Klik untuk menyinkronkan antrean offline"
                      : "Mode offline: mutasi baru masuk antrean lokal"
                  }
                  className="mt-0.5 inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900"
                >
                  <WifiOff className="h-3 w-3 shrink-0" />
                  <span>
                    {queueCount > 0 ? `Offline Queue (${queueCount})` : "Offline Queue"}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Desktop Navigation Tabs */}
          <div className="hidden flex-wrap items-center gap-1.5 md:flex">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => navigateTab(id)}
                className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent px-3 text-xs font-semibold leading-none transition-colors ${
                  tab === id
                    ? "bg-teal-700 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setReviewMode(!reviewMode)}
              title="Mode Review: tampilkan semua form secara terbuka"
              className={`inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold leading-none transition-colors ${
                reviewMode
                  ? "border-amber-400 bg-amber-100 text-amber-900"
                  : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              <Eye className="h-3.5 w-3.5 shrink-0" />
              <span>Mode Review</span>
            </button>
            <button
              type="button"
              onClick={() => setQuickOpen(true)}
              title="Tambah Cepat"
              className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-transparent bg-amber-600 px-2.5 text-xs font-semibold leading-none text-white transition-colors hover:bg-amber-700"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" />
              <span>Cepat</span>
            </button>
            <button
              type="button"
              onClick={() => setTxView({ mode: "create", tx: null })}
              title="Tambah Manual"
              className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-transparent bg-teal-700 px-2.5 text-xs font-semibold leading-none text-white transition-colors hover:bg-teal-800"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>Manual</span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap"}
              aria-label={isDark ? "Mode Terang" : "Mode Gelap"}
              className="inline-flex h-8 w-[5.5rem] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-xs font-semibold leading-none text-slate-700 transition-colors hover:bg-slate-100"
            >
              {isDark ? (
                <>
                  <Sun className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>Terang</span>
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 shrink-0" />
                  <span>Gelap</span>
                </>
              )}
            </button>
          </div>

          {/* Mobile Header Controls (Settings + Theme) */}
          <div className="flex shrink-0 items-center gap-1.5 md:hidden">
            <button
              type="button"
              onClick={() => navigateTab("settings")}
              title="Settings"
              aria-label="Settings"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${
                tab === "settings"
                  ? "border-teal-700 bg-teal-700 text-white"
                  : "border-slate-300 bg-slate-50 text-slate-700"
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap"}
              aria-label={isDark ? "Mode Terang" : "Mode Gelap"}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-slate-50 text-slate-700"
            >
              {isDark ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </header>
      )}

      <FeedbackHost />
      {switchingAccountName && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/55 px-6 backdrop-blur-[2px]"
          role="status"
          aria-live="polite"
        >
          <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-6 text-center shadow-2xl">
            <Loader2 className="h-7 w-7 animate-spin text-teal-600" />
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-slate-900">Mengganti Akun...</div>
              <div className="truncate text-xs text-slate-500">{switchingAccountName}</div>
            </div>
          </div>
        </div>
      )}

      <main
        className={`mx-auto max-w-7xl px-4 ${
          isFullscreen ? "py-4" : "pb-24 pt-5 md:py-6"
        }`}
      >
        <React.Suspense
          fallback={
            <div className="rounded-xl border border-slate-200 bg-white py-12 text-center text-xs font-semibold text-slate-500">
              Memuat halaman...
            </div>
          }
        >
        {txView && (
          <TransactionPage
            mode={txView.mode}
            tx={txView.tx}
            accountId={activeAccountId}
            preferences={preferences}
            onChangeMode={(mode) => setTxView((prev) => (prev ? { ...prev, mode } : prev))}
            onClose={(changed) => {
              setTxView(null);
              if (changed) setTxRefreshToken((n) => n + 1);
            }}
          />
        )}
        <div key={activeAccountId ?? "default"} className={txView ? "hidden" : undefined}>
        {tab === "dashboard" && (
          <Dashboard
            onNavigate={setTab}
            accountId={activeAccountId}
            preferences={preferences}
            pendingCount={pendingCount}
            monthKey={monthKey}
            onChangeMonth={setMonthKey}
            refreshToken={txRefreshToken}
            onOpenTransaction={(tx) => setTxView({ mode: "detail", tx })}
          />
        )}
        {tab === "calendar" && (
          <CalendarView
            monthKey={monthKey}
            onChangeMonth={setMonthKey}
            accountId={activeAccountId}
            preferences={preferences}
            pendingCount={pendingCount}
            onOpenPending={() => setTab("import")}
            onQuickAddAtDate={(dateDisplay) => {
              setQuickDefaultDate(dateDisplay);
              setQuickOpen(true);
            }}
            refreshToken={txRefreshToken}
            onOpenTransaction={(tx) => setTxView({ mode: "detail", tx })}
            onTransactionsChanged={() => setTxRefreshToken((n) => n + 1)}
          />
        )}
        {tab === "statistic" && (
          <StatisticView
            monthKey={monthKey}
            onChangeMonth={setMonthKey}
            accountId={activeAccountId}
            preferences={preferences}
            pendingCount={pendingCount}
            onOpenPending={() => setTab("import")}
            onNavigate={setTab}
            onOpenTransaction={(tx) => setTxView({ mode: "detail", tx })}
            refreshToken={txRefreshToken}
          />
        )}
        {tab === "budgets" && (
          <Budgets
            accountId={activeAccountId}
            refreshToken={txRefreshToken}
            onOpenTransaction={(tx) => setTxView({ mode: "detail", tx })}
          />
        )}
        {tab === "goals" && (
          <Goals
            accountId={activeAccountId}
            onTransactionRecorded={() => setTxRefreshToken((n) => n + 1)}
          />
        )}
        {tab === "bills" && <RecurringBills />}
        {tab === "debts" && <Debts />}
        {(tab === "wallets" || tab === "manage") && (
          <CategoriesWallets
            accountId={activeAccountId}
            preferences={preferences}
            refreshToken={txRefreshToken}
            onOpenTransaction={(tx) => setTxView({ mode: "detail", tx })}
          />
        )}
        {tab === "categories" && (
          <CategoriesDashboard
            accountId={activeAccountId}
            preferences={preferences}
            refreshToken={txRefreshToken}
            onOpenTransaction={(tx) => setTxView({ mode: "detail", tx })}
          />
        )}
        {tab === "insights" && <InsightsHub accountId={activeAccountId} />}
        {tab === "import" && <StagingImport />}
        {tab === "export" && (
          <ExportBackup
            isAdmin={!authState.multi_user || authState.current_user?.role === "admin"}
          />
        )}
        {tab === "settings" && (
          <SettingsHub
            accounts={accounts}
            onAccountsChange={setAccounts}
            preferences={preferences}
            onPreferencesChange={setPreferences}
            onNavigate={setTab}
            authRequired={authRequired}
            authMode={authState.current_user?.auth_mode || authState.auth_mode}
            activeAccountId={activeAccountId}
            currentUsername={authState.current_user?.display_name || authState.current_user?.username}
            onLogout={handleLogout}
            onDataReset={async () => {
              clearSwrCache();
              setTxRefreshToken((n) => n + 1);
              await loadWorkspaceMeta();
            }}
          />
        )}
        {tab === "account" && (
          <Account
            authState={authState}
            onAuthChange={checkAuth}
            onLockNow={handleLogout}
          />
        )}
        </div>
        </React.Suspense>
      </main>

      <QuickEntrySheet
        open={quickOpen}
        defaultDate={quickDefaultDate}
        accountId={activeAccountId}
        onClose={() => {
          setQuickOpen(false);
          setQuickDefaultDate(undefined);
        }}
        onSuccess={() => {
          setTxRefreshToken((n) => n + 1);
        }}
      />

      {/* Mobile Add Choice Popover ("Tambah Cepat" & "Tambah Manual") */}
      {addMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/30 md:hidden"
          onClick={() => setAddMenuOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-x-4 bottom-20 mx-auto max-w-xs space-y-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => {
                setAddMenuOpen(false);
                setQuickDefaultDate(undefined);
                setQuickOpen(true);
              }}
              className="flex w-full items-center gap-3 rounded-xl bg-amber-600 px-4 py-3 text-left text-white transition hover:bg-amber-700 active:scale-[0.99]"
            >
              <Zap className="h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <div className="text-sm font-bold">Tambah Cepat</div>
                <div className="text-[11px] text-slate-300">
                  Input kilat 1 tangan atau scan struk
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => {
                setAddMenuOpen(false);
                setTxView({ mode: "create", tx: null });
              }}
              className="flex w-full items-center gap-3 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-left text-teal-900 transition active:scale-[0.99]"
            >
              <Plus className="h-5 w-5 shrink-0 text-teal-700" />
              <div>
                <div className="text-sm font-bold">Tambah Manual</div>
                <div className="text-[11px] text-teal-700">
                  Buka halaman form transaksi lengkap
                </div>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar: Transaction | Calendar | + FAB | Statistic | Dompet */}
      {!isFullscreen && showIosInstallHint && (
        <div className="fixed inset-x-3 bottom-20 z-30 rounded-2xl border border-teal-200 bg-white p-3.5 shadow-xl md:hidden">
          <div className="flex items-start justify-between gap-2">
            <div className="text-xs text-slate-700">
              <div className="font-bold text-slate-900">Install di iPhone / iPad</div>
              <p className="mt-0.5 leading-relaxed">
                Buka di <strong>Safari</strong>, ketuk tombol{" "}
                <strong>Share (Bagikan)</strong> lalu pilih{" "}
                <strong>Tambah ke Layar Utama (Add to Home Screen)</strong>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowIosInstallHint(false);
                try {
                  localStorage.setItem("mc_ios_install_dismissed", "1");
                } catch {
                  // ignore
                }
              }}
              className="shrink-0 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {!isFullscreen && (
      <nav
        aria-label="Navigasi Bawah Mobile"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        <div className="grid grid-cols-5 items-center px-1 py-1.5">
          <button
            type="button"
            onClick={() => navigateTab("dashboard")}
            className={`flex flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold ${
              tab === "dashboard" ? "text-teal-700" : "text-slate-600"
            }`}
          >
            <LayoutDashboard className="h-5 w-5" />
            <span>Transaction</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTab("calendar")}
            className={`flex flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold ${
              tab === "calendar" ? "text-teal-700" : "text-slate-600"
            }`}
          >
            <CalendarDays className="h-5 w-5" />
            <span>Calendar</span>
          </button>

          <button
            type="button"
            onClick={() => setAddMenuOpen((v) => !v)}
            title="Tambah Transaksi"
            aria-label="Tambah Transaksi"
            aria-expanded={addMenuOpen}
            className="mx-auto -mt-5 flex h-12 w-12 items-center justify-center rounded-full bg-teal-700 text-white shadow-lg ring-4 ring-white active:scale-95"
          >
            <Plus className="h-6 w-6" />
          </button>

          <button
            type="button"
            onClick={() => navigateTab("statistic")}
            className={`flex flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold ${
              tab === "statistic" ? "text-teal-700" : "text-slate-600"
            }`}
          >
            <BarChart3 className="h-5 w-5" />
            <span>Statistic</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTab("wallets")}
            className={`flex flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold ${
              tab === "wallets" ? "text-teal-700" : "text-slate-600"
            }`}
          >
            <Wallet className="h-5 w-5" />
            <span>Dompet</span>
          </button>
        </div>
      </nav>
      )}
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <AppShell />
    </ThemeProvider>
  );
}

export default App;
