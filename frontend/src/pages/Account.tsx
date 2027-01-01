import React, { useEffect, useState } from "react";
import {
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Plus,
  ShieldOff,
  Trash2,
  Unlock,
  UserCheck,
  Users,
} from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { apiFetch } from "../lib/api";
import { notifyFeedback } from "../lib/feedback";

export interface AuthUserSummary {
  id: number;
  username: string;
  display_name: string;
  role: "admin" | "user";
  auth_mode?: string;
  is_active?: boolean;
  created_at?: string;
}

export interface AuthState {
  auth_required: boolean;
  authenticated: boolean;
  auth_mode: "none" | "pin" | "password" | "env";
  source: "none" | "account" | "env";
  multi_user?: boolean;
  allow_register?: boolean;
  invite_code_required?: boolean;
  current_user?: AuthUserSummary | null;
}

interface AccountProps {
  authState: AuthState;
  onAuthChange: () => Promise<void>;
  onLockNow: () => Promise<void>;
}

export function Account({ authState, onAuthChange, onLockNow }: AccountProps) {
  const [mode, setMode] = useState<"pin" | "password">(
    authState.auth_mode === "password" ? "password" : "pin"
  );
  const [currentSecret, setCurrentSecret] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [disableSecret, setDisableSecret] = useState("");
  const [showText, setShowText] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Admin Multi-User Management state
  const isAdmin = authState.current_user?.role === "admin";
  const [users, setUsers] = useState<AuthUserSummary[]>([]);
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newUserMode, setNewUserMode] = useState<"pin" | "password">("pin");
  const [newUserSecret, setNewUserSecret] = useState("");
  const [userBusy, setUserBusy] = useState(false);
  const [pendingDeleteUser, setPendingDeleteUser] = useState<AuthUserSummary | null>(null);
  const [inviteCode, setInviteCode] = useState("");
  const [profileName, setProfileName] = useState(authState.current_user?.display_name || "");
  const [profileBusy, setProfileBusy] = useState(false);
  const [selfDeleteSecret, setSelfDeleteSecret] = useState("");
  const [confirmSelfDelete, setConfirmSelfDelete] = useState(false);

  const loadUsers = async () => {
    if (!isAdmin) return;
    try {
      const [usersRes, polRes] = await Promise.all([
        apiFetch<{ items: AuthUserSummary[] }>("/api/auth/users"),
        apiFetch<{ invite_code?: string }>("/api/auth/registration-policy").catch(() => ({
          invite_code: "",
        })),
      ]);
      setUsers(usersRes.items || []);
      setInviteCode(polRes.invite_code || "");
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setProfileName(authState.current_user?.display_name || "");
  }, [authState.current_user?.display_name]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileName.trim()) return;
    setProfileBusy(true);
    setError(null);
    try {
      await apiFetch("/api/auth/profile", {
        method: "PUT",
        body: JSON.stringify({ display_name: profileName.trim() }),
      });
      await onAuthChange();
      notifyFeedback("success", "Nama tampilan diperbarui.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal memperbarui profil.";
      setError(msg);
      notifyFeedback("error", msg);
    } finally {
      setProfileBusy(false);
    }
  };

  const handleSaveInviteCode = async (nextCode: string) => {
    setUserBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ invite_code?: string; invite_code_required?: boolean }>(
        "/api/auth/registration-policy",
        {
          method: "POST",
          body: JSON.stringify({
            allow_register: authState.allow_register !== false,
            invite_code: nextCode,
          }),
        }
      );
      setInviteCode(res.invite_code || "");
      await onAuthChange();
      notifyFeedback(
        "success",
        res.invite_code_required
          ? "Kode undangan pendaftaran disimpan."
          : "Kode undangan pendaftaran dihapus."
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal menyimpan kode undangan.";
      setError(msg);
      notifyFeedback("error", msg);
    } finally {
      setUserBusy(false);
    }
  };

  const handleDeleteSelfAccount = async () => {
    setConfirmSelfDelete(false);
    setUserBusy(true);
    setError(null);
    try {
      await apiFetch("/api/auth/delete-self", {
        method: "POST",
        body: JSON.stringify({ current_secret: selfDeleteSecret.trim() }),
      });
      setSelfDeleteSecret("");
      notifyFeedback("success", "Akun dan seluruh data Anda telah dihapus.");
      await onAuthChange();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal menghapus akun.";
      setError(msg);
      notifyFeedback("error", msg);
    } finally {
      setUserBusy(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      loadUsers();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, authState.current_user?.id]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setUserBusy(true);
    try {
      const res = await apiFetch<{ items: AuthUserSummary[] }>("/api/auth/users", {
        method: "POST",
        body: JSON.stringify({
          username: newUsername.trim(),
          display_name: newDisplayName.trim() || newUsername.trim(),
          mode: newUserMode,
          secret: newUserSecret.trim(),
          role: "user",
        }),
      });
      setUsers(res.items || []);
      setNewUsername("");
      setNewDisplayName("");
      setNewUserSecret("");
      notifyFeedback("success", "Pengguna baru berhasil ditambahkan.");
      await onAuthChange();
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal menambah pengguna."
      );
    } finally {
      setUserBusy(false);
    }
  };

  const handleToggleUserActive = async (u: AuthUserSummary) => {
    try {
      const res = await apiFetch<{ items: AuthUserSummary[] }>(`/api/auth/users/${u.id}`, {
        method: "PUT",
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      setUsers(res.items || []);
      notifyFeedback(
        "success",
        `Pengguna "${u.display_name}" ${!u.is_active ? "diaktifkan" : "dinonaktifkan"}.`
      );
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal mengubah status pengguna."
      );
    }
  };

  const confirmDeleteUser = async () => {
    if (!pendingDeleteUser) return;
    const target = pendingDeleteUser;
    setPendingDeleteUser(null);
    try {
      const res = await apiFetch<{ items: AuthUserSummary[] }>(`/api/auth/users/${target.id}`, {
        method: "DELETE",
      });
      setUsers(res.items || []);
      notifyFeedback("success", `Pengguna "${target.display_name}" beserta datanya dihapus.`);
      await onAuthChange();
    } catch (err) {
      notifyFeedback(
        "error",
        err instanceof Error ? err.message : "Gagal menghapus pengguna."
      );
    }
  };

  const isLocked = authState.auth_required;
  const isEnvManaged = authState.source === "env";

  const statusLabel =
    authState.auth_mode === "pin"
      ? "PIN Angka Aktif"
      : authState.auth_mode === "password"
      ? "Password Aktif"
      : authState.auth_mode === "env"
      ? "Kunci Server Aktif"
      : "Tanpa Kunci (Terbuka)";

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const cleanNew = newSecret.trim();
    if (mode === "pin" && (!/^\d{4,12}$/.test(cleanNew))) {
      setError("PIN angka harus terdiri dari 4 sampai 12 digit.");
      return;
    }
    if (mode === "password" && cleanNew.length < 4) {
      setError("Password minimal 4 karakter.");
      return;
    }
    if (cleanNew !== confirmSecret.trim()) {
      setError(mode === "pin" ? "Konfirmasi PIN tidak cocok." : "Konfirmasi password tidak cocok.");
      return;
    }
    if (isLocked && !currentSecret.trim()) {
      setError("Masukkan PIN / password saat ini terlebih dahulu.");
      return;
    }

    setBusy(true);
    try {
      await apiFetch("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify({
          mode,
          secret: cleanNew,
          current_secret: currentSecret.trim(),
        }),
      });
      setCurrentSecret("");
      setNewSecret("");
      setConfirmSecret("");
      const okMsg =
        mode === "pin"
          ? "PIN angka berhasil disimpan."
          : "Password berhasil disimpan.";
      setSuccess(okMsg);
      notifyFeedback("success", okMsg);
      await onAuthChange();
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menyimpan kunci.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!disableSecret.trim()) {
      setError("Masukkan PIN / password saat ini untuk menonaktifkan kunci.");
      return;
    }
    setBusy(true);
    try {
      await apiFetch("/api/auth/disable", {
        method: "POST",
        body: JSON.stringify({ current_secret: disableSecret.trim() }),
      });
      setDisableSecret("");
      const okMsg = "Kunci dinonaktifkan. Money Compass sekarang terbuka tanpa PIN.";
      setSuccess(okMsg);
      notifyFeedback("success", okMsg);
      await onAuthChange();
    } catch (err) {
      const eMsg = err instanceof Error ? err.message : "Gagal menonaktifkan kunci.";
      setError(eMsg);
      notifyFeedback("error", eMsg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                isLocked
                  ? "bg-teal-100 text-teal-700"
                  : "bg-slate-100 text-slate-600"
              }`}
            >
              {isLocked ? <Lock className="h-5 w-5" /> : <Unlock className="h-5 w-5" />}
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Keamanan Akun</h2>
              <p className="text-xs font-medium text-slate-600">{statusLabel}</p>
            </div>
          </div>

          {isLocked && (
            <button
              type="button"
              onClick={onLockNow}
              className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Kunci Sekarang
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">
          {error}
        </div>
      )}

      <form
        onSubmit={handleSave}
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <KeyRound className="h-4 w-4 text-teal-700" />
          <span>{isLocked ? "Ubah Kunci Aplikasi" : "Buat PIN / Password"}</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setMode("pin");
              setNewSecret("");
              setConfirmSecret("");
              setError(null);
            }}
            className={`rounded-lg border py-2 text-xs font-semibold transition ${
              mode === "pin"
                ? "border-teal-700 bg-teal-700 text-white"
                : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
            }`}
          >
            PIN Angka (4–12 digit)
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("password");
              setNewSecret("");
              setConfirmSecret("");
              setError(null);
            }}
            className={`rounded-lg border py-2 text-xs font-semibold transition ${
              mode === "password"
                ? "border-teal-700 bg-teal-700 text-white"
                : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
            }`}
          >
            Password
          </button>
        </div>

        {isLocked && (
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700">
              PIN / Password Saat Ini
            </label>
            <input
              type={showText ? "text" : "password"}
              inputMode={
                (authState.current_user?.auth_mode || authState.auth_mode) === "pin"
                  ? "numeric"
                  : "text"
              }
              pattern={
                (authState.current_user?.auth_mode || authState.auth_mode) === "pin"
                  ? "[0-9]*"
                  : undefined
              }
              autoComplete="off"
              value={currentSecret}
              onChange={(e) => setCurrentSecret(e.target.value)}
              placeholder="Masukkan kunci yang aktif sekarang"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
        )}

        <div className="space-y-1">
          <label className="text-xs font-semibold text-slate-700">
            {mode === "pin" ? "PIN Baru (Angka)" : "Password Baru"}
          </label>
          <div className="relative">
            <input
              type={showText ? "text" : "password"}
              inputMode={mode === "pin" ? "numeric" : "text"}
              pattern={mode === "pin" ? "[0-9]*" : undefined}
              autoComplete="off"
              value={newSecret}
              onChange={(e) =>
                setNewSecret(
                  mode === "pin" ? e.target.value.replace(/\D/g, "").slice(0, 12) : e.target.value
                )
              }
              placeholder={mode === "pin" ? "Contoh: 123456" : "Minimal 4 karakter"}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 text-sm"
              required
            />
            <button
              type="button"
              onClick={() => setShowText((v) => !v)}
              aria-label={showText ? "Sembunyikan" : "Tampilkan"}
              className="absolute inset-y-0 right-2 flex items-center text-slate-500 hover:text-slate-700"
            >
              {showText ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-semibold text-slate-700">
            {mode === "pin" ? "Ulangi PIN Baru" : "Ulangi Password Baru"}
          </label>
          <input
            type={showText ? "text" : "password"}
            inputMode={mode === "pin" ? "numeric" : "text"}
            pattern={mode === "pin" ? "[0-9]*" : undefined}
            autoComplete="off"
            value={confirmSecret}
            onChange={(e) =>
              setConfirmSecret(
                mode === "pin" ? e.target.value.replace(/\D/g, "").slice(0, 12) : e.target.value
              )
            }
            placeholder={mode === "pin" ? "Ulangi PIN" : "Ulangi password"}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            required
          />
        </div>

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-teal-700 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
        >
          {busy ? "Menyimpan..." : isLocked ? "Simpan Perubahan" : "Aktifkan Kunci"}
        </button>
      </form>

      {isLocked && !isEnvManaged && (
        <form
          onSubmit={handleDisable}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <ShieldOff className="h-4 w-4 text-red-600" />
            <span>Nonaktifkan Kunci</span>
          </div>
          <p className="text-xs text-slate-600">
            Kembalikan Money Compass ke mode terbuka tanpa PIN atau password.
          </p>
          <input
            type={showText ? "text" : "password"}
            inputMode={
              (authState.current_user?.auth_mode || authState.auth_mode) === "pin"
                ? "numeric"
                : "text"
            }
            pattern={
              (authState.current_user?.auth_mode || authState.auth_mode) === "pin"
                ? "[0-9]*"
                : undefined
            }
            autoComplete="off"
            value={disableSecret}
            onChange={(e) => setDisableSecret(e.target.value)}
            placeholder="Masukkan PIN / password saat ini"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            required
          />
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg border border-red-300 bg-red-50 py-2 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-60"
          >
            Hapus PIN / Password
          </button>
        </form>
      )}

      {isEnvManaged && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          Kunci saat ini masih berasal dari pengaturan server (<code>LOKAFIN_AUTH_TOKEN</code>).
          Anda bisa langsung menggantinya ke PIN/Password pribadi lewat form di atas, atau hapus
          pengaturan tersebut di Vercel jika ingin mode tanpa kunci secara default.
        </div>
      )}

      {authState.current_user && (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-xs shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-teal-700" />
              <span>
                Login sebagai <strong>{authState.current_user.display_name}</strong> (
                <code>@{authState.current_user.username}</code>)
              </span>
            </div>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
              {authState.current_user.role === "admin" ? "Admin" : "Pengguna"}
            </span>
          </div>
          <form onSubmit={handleSaveProfile} className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <input
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder="Nama Tampilan"
              maxLength={50}
              className="min-w-[160px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
              required
            />
            <button
              type="submit"
              disabled={profileBusy}
              className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {profileBusy ? "Menyimpan..." : "Simpan Nama"}
            </button>
          </form>
        </div>
      )}

      {isAdmin && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-teal-700" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Kelola Pengguna (Data Terpisah per Orang)
              </h3>
              <p className="text-xs text-slate-500">
                Setiap pengguna memiliki dompet, transaksi, anggaran, tagihan, dan hutang sendiri.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
            <div>
              <div className="font-bold text-slate-900">Pendaftaran Akun Baru Mandiri</div>
              <div className="text-[11px] text-slate-500">
                Status:{" "}
                <strong className={authState.allow_register !== false ? "text-emerald-700" : "text-amber-700"}>
                  {authState.allow_register !== false ? "Aktif" : "Nonaktif"}
                </strong>
              </div>
            </div>
            <button
              type="button"
              disabled={userBusy}
              onClick={async () => {
                const nextAllow = authState.allow_register === false;
                setUserBusy(true);
                setError(null);
                try {
                  await apiFetch("/api/auth/registration-policy", {
                    method: "POST",
                    body: JSON.stringify({ allow_register: nextAllow }),
                  });
                  await onAuthChange();
                  notifyFeedback(
                    "success",
                    nextAllow
                      ? "Pendaftaran akun baru mandiri diaktifkan."
                      : "Pendaftaran akun baru mandiri dinonaktifkan."
                  );
                } catch (e) {
                  const msg = e instanceof Error ? e.message : "Gagal mengubah kebijakan pendaftaran.";
                  setError(msg);
                  notifyFeedback("error", msg);
                } finally {
                  setUserBusy(false);
                }
              }}
              className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold transition-colors disabled:opacity-60 ${
                authState.allow_register !== false
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-teal-700 bg-teal-700 text-white hover:bg-teal-800"
              }`}
            >
              {authState.allow_register !== false ? "Nonaktifkan" : "Aktifkan"}
            </button>
          </div>

          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
            <div>
              <div className="font-bold text-slate-900">Invite Code (Opsional)</div>
              <div className="text-[11px] text-slate-500">
                Jika diisi, pengguna baru wajib memasukkan kode ini saat daftar mandiri.
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="Contoh: KELUARGA2027"
                className="min-w-[150px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={userBusy}
                onClick={() => handleSaveInviteCode(inviteCode)}
                className="rounded-lg bg-teal-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                Simpan Kode
              </button>
              {inviteCode && (
                <button
                  type="button"
                  disabled={userBusy}
                  onClick={() => handleSaveInviteCode("")}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                >
                  Hapus Kode
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleCreateUser} className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value.toLowerCase().replace(/\s+/g, ""))}
                placeholder="Username (mis. janedoe)"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                required
              />
              <input
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Nama Tampilan (mis. Jane Doe)"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setNewUserMode("pin");
                  setNewUserSecret("");
                }}
                className={`rounded-lg border py-1.5 text-xs font-semibold ${
                  newUserMode === "pin"
                    ? "border-teal-700 bg-teal-50 text-teal-900"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                PIN Angka
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewUserMode("password");
                  setNewUserSecret("");
                }}
                className={`rounded-lg border py-1.5 text-xs font-semibold ${
                  newUserMode === "password"
                    ? "border-teal-700 bg-teal-50 text-teal-900"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Password
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type={showText ? "text" : "password"}
                inputMode={newUserMode === "pin" ? "numeric" : "text"}
                pattern={newUserMode === "pin" ? "[0-9]*" : undefined}
                autoComplete="off"
                value={newUserSecret}
                onChange={(e) =>
                  setNewUserSecret(
                    newUserMode === "pin"
                      ? e.target.value.replace(/\D/g, "").slice(0, 12)
                      : e.target.value
                  )
                }
                placeholder={newUserMode === "pin" ? "PIN awal (4-12 digit)" : "Password awal (min 4 karakter)"}
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                required
              />
              <button
                type="submit"
                disabled={userBusy}
                className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" />
                Tambah
              </button>
            </div>
          </form>

          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {users.map((u) => (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
              >
                <div>
                  <div className="font-bold text-slate-900">
                    {u.display_name}{" "}
                    <span className="font-mono font-normal text-slate-500">@{u.username}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {u.role === "admin" ? "Admin Utama" : "Pengguna"} ·{" "}
                    {u.auth_mode === "pin" ? "PIN" : u.auth_mode === "password" ? "Password" : "Terbuka"}
                  </div>
                </div>
                {u.id !== 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleToggleUserActive(u)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                        u.is_active
                          ? "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          : "border-emerald-300 bg-emerald-50 text-emerald-800"
                      }`}
                    >
                      {u.is_active ? "Nonaktifkan" : "Aktifkan"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDeleteUser(u)}
                      className="rounded-lg border border-red-200 bg-red-50 p-1.5 text-red-700 hover:bg-red-100"
                      title="Hapus Pengguna"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {authState.current_user && authState.current_user.role !== "admin" && (
        <div className="space-y-3 rounded-xl border border-red-200 bg-red-50/40 p-5 text-xs shadow-sm">
          <div>
            <h3 className="text-sm font-bold text-red-800">Hapus Akun & Data Saya</h3>
            <p className="mt-0.5 text-[11px] text-slate-600">
              Menghapus akun ini beserta seluruh transaksi, dompet, goal, dan hutang milik Anda secara permanen.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="password"
              inputMode={
                (authState.current_user?.auth_mode || authState.auth_mode) === "pin"
                  ? "numeric"
                  : "text"
              }
              pattern={
                (authState.current_user?.auth_mode || authState.auth_mode) === "pin"
                  ? "[0-9]*"
                  : undefined
              }
              autoComplete="off"
              value={selfDeleteSecret}
              onChange={(e) => setSelfDeleteSecret(e.target.value)}
              placeholder="Konfirmasi PIN / Password Anda"
              className="min-w-[160px] flex-1 rounded-lg border border-red-300 bg-white px-3 py-2 text-xs"
            />
            <button
              type="button"
              disabled={userBusy || !selfDeleteSecret.trim()}
              onClick={() => setConfirmSelfDelete(true)}
              className="rounded-lg bg-red-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
            >
              Hapus Akun Saya
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmSelfDelete}
        title="Hapus Akun & Seluruh Data?"
        description="Tindakan ini tidak dapat dibatalkan. Semua data Anda akan dihapus permanen."
        confirmLabel="Ya, Hapus Akun"
        danger
        onConfirm={handleDeleteSelfAccount}
        onCancel={() => setConfirmSelfDelete(false)}
      />

      <ConfirmDialog
        open={pendingDeleteUser !== null}
        title="Hapus Pengguna?"
        description={
          pendingDeleteUser
            ? `Pengguna "${pendingDeleteUser.display_name}" (@${pendingDeleteUser.username}) beserta seluruh transaksi, dompet, dan catatannya akan dihapus permanen. Lanjutkan?`
            : ""
        }
        confirmLabel="Hapus Permanen"
        danger
        onConfirm={confirmDeleteUser}
        onCancel={() => setPendingDeleteUser(null)}
      />
    </div>
  );
}
