import { enqueueOfflineMutation, generateIdempotencyKey } from "./offlineQueue";
import { beginGlobalLoading } from "./feedback";

export interface CategoryStyle {
  color: string;
  icon: string;
}

export interface SubcategoryItem {
  id: number;
  category_id: number | null;
  category_name: string;
  name: string;
  sort_order: number;
}

export interface CategoryDetail {
  name: string;
  color: string;
  icon: string;
  type?: "EXPENSE" | "INCOME";
  sort_order?: number;
  subcategories?: SubcategoryItem[];
  tx_count: number;
  expense_count: number;
  income_count: number;
  total_expense: number;
  total_income: number;
  net_amount: number;
  expense_share_pct: number;
  rule_count: number;
  is_deletable: boolean;
}

export interface WalletBalance {
  id: number;
  name: string;
  initial_balance: number;
  balance: number;
  is_active: boolean;
  color: string;
  icon: string;
  account_id?: number;
  exclude_from_balance?: boolean;
  is_archived?: boolean;
  sort_order?: number;
  tx_count?: number;
  total_in?: number;
  total_out?: number;
}

export interface AccountItem {
  id: number;
  name: string;
  sort_order: number;
  is_default: boolean;
  created_at: string;
}

export interface Preferences {
  carry_over: boolean;
  ignore_future_balance: boolean;
  first_day_of_week: "Monday" | "Sunday";
  first_day_of_month: number;
  startup_screen: string;
  language: "id" | "en";
  smart_reminder: boolean;
  income_color: string;
  expense_color: string;
  accent_color?: string;
  keyboard_zero_mode: "none" | "000";
  currency: string;
  currency_format: string;
}

export interface FutureBillOccurrence {
  bill_id: number;
  title: string;
  category: string;
  wallet: string;
  amount: number;
  frequency: string;
  due_date: string;
  is_virtual_preview: boolean;
}

export interface CalendarDaySummary {
  date: string;
  day: number;
  income: number;
  expense: number;
  net: number;
  tx_count: number;
  future_recurring: FutureBillOccurrence[];
}

export interface MonthlyOverview {
  month_key: string;
  period_start: string;
  period_end: string;
  first_day_of_month: number;
  carry_over_enabled: boolean;
  ignore_future_balance: boolean;
  carry_over_amount: number;
  opening_balance: number;
  ending_balance: number;
  income: number;
  expense: number;
  net: number;
  total_with_carry_over: number;
  excluded_wallets: {
    id: number;
    name: string;
    balance: number;
    is_archived: boolean;
    exclude_from_balance: boolean;
    is_active: boolean;
  }[];
  excluded_balance_total: number;
  expense_structure: {
    category: string;
    amount: number;
    pct: number;
    color: string;
    icon: string;
  }[];
  income_structure?: {
    category: string;
    amount: number;
    pct: number;
    color: string;
    icon: string;
  }[];
  calendar_days: CalendarDaySummary[];
}

export interface GoalItem {
  id: number;
  account_id: number;
  name: string;
  target_amount: number;
  current_amount: number;
  remaining_amount: number;
  progress_pct: number;
  target_date: string | null;
  color: string;
  currency: string;
  status: "ONGOING" | "ACHIEVED";
  memo: string;
  created_at: string;
}

export interface TransactionRow {
  id: number;
  timestamp: string;
  date_display: string;
  type: "Expense" | "Income" | "Transfer";
  category: string;
  subcategory?: string;
  amount: number;
  currency: string;
  memo: string;
  wallet_raw: string;
  source_wallet: string;
  target_wallet: string | null;
  source_file: string | null;
  has_receipt?: boolean;
  wallet_effect?: number;
  wallet_direction?: string;
}

export interface TransactionAttachment {
  id: number;
  transaction_id: number;
  filename: string;
  mime_type: string;
  data_url: string;
  created_at: string;
}

export interface BudgetItem {
  id: number;
  category: string;
  subcategory?: string;
  targets?: { category: string; subcategory: string }[];
  month_key: string;
  limit_amount: number;
  rollover_enabled: boolean;
  rollover_amount: number;
  effective_limit: number;
  spent_amount: number;
  remaining_amount: number;
  utilization_pct: number;
  status: "SAFE" | "NEAR LIMIT" | "OVER BUDGET";
  name?: string;
  color?: string;
  period?: string;
  day_of_month?: number;
  is_fix_spending?: boolean;
}

export interface BudgetStatusResponse {
  month_key: string;
  items: BudgetItem[];
  variable_items?: BudgetItem[];
  fix_spending_items?: BudgetItem[];
  variable_limit?: number;
  variable_spent?: number;
  fix_spending_limit?: number;
  fix_spending_spent?: number;
  unbudgeted_expenses: { category: string; spent_amount: number }[];
  total_limit: number;
  total_effective_limit: number;
  total_spent: number;
  total_all_expenses: number;
  overall_pct: number;
  overall_status: "SAFE" | "NEAR LIMIT" | "OVER BUDGET";
  categories?: string[];
  category_styles?: Record<string, CategoryStyle>;
}

export interface RecurringBill {
  id: number;
  title: string;
  category: string;
  subcategory?: string;
  bill_type?: "EXPENSE" | "INCOME";
  wallet: string;
  amount: number;
  frequency: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  due_day: number;
  next_due_date: string;
  auto_remind_days: number;
  is_active: boolean;
  future_preview_enabled?: boolean;
  days_until_due: number;
  due_status: "OVERDUE" | "DUE TODAY" | "UPCOMING" | "SCHEDULED";
}

export interface DebtPayment {
  id: number;
  debt_id: number;
  amount: number;
  paid_at: string;
  wallet: string;
  transaction_id: number | null;
  note: string;
}

export interface DebtItem {
  id: number;
  title: string;
  counterparty: string;
  debt_type: "DEBT_OWED" | "RECEIVABLE";
  principal_amount: number;
  remaining_amount: number;
  paid_amount: number;
  progress_pct: number;
  due_date: string | null;
  status: "ACTIVE" | "PARTIAL" | "PAID";
  memo: string;
  color?: string;
  donot_use_wallet?: boolean;
  installment_months?: number | null;
  installment_schedule?: number[];
  next_installment_index?: number | null;
  next_installment_amount?: number | null;
  created_at: string;
  payments: DebtPayment[];
}

export interface DebtsSummary {
  total_debt_owed_remaining: number;
  total_receivable_remaining: number;
  not_yet_paid_owed?: number;
  paid_owed?: number;
  not_yet_paid_lent?: number;
  paid_lent?: number;
  net_debt_position: number;
  contacts?: string[];
  active_count: number;
  paid_count: number;
  total_count: number;
}

export interface StagingRow {
  approved: boolean;
  dup_status: string;
  dup_detail?: string;
  date_display: string;
  type: "Expense" | "Income" | "Transfer";
  category: string;
  amount: number;
  currency: string;
  memo: string;
  wallet_raw: string;
  source_file: string;
  receipt_data_url?: string;
  receipt_filename?: string;
  receipt_mime_type?: string;
}

export interface DashboardPayload {
  period: string;
  wallet: string;
  month_key: string;
  total_transactions_db: number;
  filtered_count: number;
  summary: {
    total_income: number;
    total_expense_abs: number;
    net_cashflow: number;
    transfer_volume: number;
    income_count: number;
    expense_count: number;
    transfer_count: number;
  };
  total_combined_balance: number;
  wallet_balances: WalletBalance[];
  time_series: { Periode: string; Pemasukan: number; Pengeluaran: number }[];
  expense_by_category: { Kategori: string; Total: number; Persentase: number }[];
  budget_status: BudgetStatusResponse;
  upcoming_bills: RecurringBill[];
  debts_summary: DebtsSummary;
  categories?: string[];
  category_styles?: Record<string, CategoryStyle>;
  lan_hint: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function formatIDR(value: number, withSign = false): string {
  const rounded = Math.round(Number(value || 0));
  const absFormatted = Math.abs(rounded).toLocaleString("id-ID");
  if (rounded < 0) return `-Rp ${absFormatted}`;
  if (withSign && rounded > 0) return `+Rp ${absFormatted}`;
  return `Rp ${absFormatted}`;
}

export function currentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export async function fetchCategories(includeTransfer = false): Promise<string[]> {
  const res = await apiFetch<{ items: string[] }>(
    `/api/categories?include_transfer=${includeTransfer ? "true" : "false"}`
  );
  return res.items;
}

export async function fetchCategoryDetails(
  period = "Semua"
): Promise<{ items: string[]; details: CategoryDetail[]; period: string }> {
  return apiFetch<{ items: string[]; details: CategoryDetail[]; period: string }>(
    `/api/categories?period=${encodeURIComponent(period)}`
  );
}

export async function createCategory(
  name: string,
  keywords = "",
  color?: string,
  icon?: string
): Promise<{ category: string; style?: CategoryStyle; items: string[] }> {
  return apiFetch<{ category: string; style?: CategoryStyle; items: string[] }>(
    "/api/categories",
    {
      method: "POST",
      body: JSON.stringify({
        name,
        keywords,
        ...(color ? { color } : {}),
        ...(icon ? { icon } : {}),
      }),
    }
  );
}

export async function updateCategoryStyle(
  name: string,
  payload: { color?: string; icon?: string; type?: "EXPENSE" | "INCOME"; sort_order?: number }
): Promise<{ updated: boolean; category: { name: string; color: string; icon: string } }> {
  return apiFetch<{ updated: boolean; category: { name: string; color: string; icon: string } }>(
    `/api/categories/${encodeURIComponent(name)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
}

export async function reorderCategoriesApi(orderedNames: string[]): Promise<void> {
  await apiFetch("/api/categories/reorder", {
    method: "PUT",
    body: JSON.stringify({ ordered_names: orderedNames }),
  });
}

export async function reorderBudgetsApi(orderedIds: number[]): Promise<void> {
  await apiFetch("/api/budgets/reorder", {
    method: "PUT",
    body: JSON.stringify({ ordered_ids: orderedIds }),
  });
}

export async function fetchSubcategories(categoryName?: string): Promise<SubcategoryItem[]> {
  const qs = categoryName ? `?category_name=${encodeURIComponent(categoryName)}` : "";
  const res = await apiFetch<{ items: SubcategoryItem[] }>(`/api/subcategories${qs}`);
  return res.items;
}

export async function createSubcategoryApi(
  categoryName: string,
  name: string
): Promise<SubcategoryItem> {
  const res = await apiFetch<{ item: SubcategoryItem }>("/api/subcategories", {
    method: "POST",
    body: JSON.stringify({ category_name: categoryName, name }),
  });
  return res.item;
}

export async function deleteSubcategoryApi(subId: number): Promise<void> {
  await apiFetch(`/api/subcategories/${subId}`, { method: "DELETE" });
}

export const MAX_ACCOUNTS_PER_USER = 4;

export async function fetchAccounts(): Promise<AccountItem[]> {
  const res = await apiFetch<{ items: AccountItem[] }>("/api/accounts");
  return res.items;
}

export async function createAccountApi(name: string, isDefault = false): Promise<AccountItem[]> {
  const res = await apiFetch<{ items: AccountItem[] }>("/api/accounts", {
    method: "POST",
    body: JSON.stringify({ name, is_default: isDefault }),
  });
  return res.items;
}

export async function updateAccountApi(
  accountId: number,
  payload: { name?: string; is_default?: boolean; sort_order?: number }
): Promise<AccountItem[]> {
  const res = await apiFetch<{ items: AccountItem[] }>(`/api/accounts/${accountId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return res.items;
}

export async function reorderAccountsApi(orderedIds: number[]): Promise<AccountItem[]> {
  const res = await apiFetch<{ items: AccountItem[] }>("/api/accounts/reorder", {
    method: "PUT",
    body: JSON.stringify({ ordered_ids: orderedIds }),
  });
  return res.items;
}

export async function deleteAccountApi(accountId: number): Promise<AccountItem[]> {
  const res = await apiFetch<{ items: AccountItem[] }>(`/api/accounts/${accountId}`, {
    method: "DELETE",
  });
  return res.items;
}

export async function fetchPreferences(): Promise<Preferences> {
  return apiFetch<Preferences>("/api/settings/preferences");
}

export async function savePreferences(updates: Partial<Preferences>): Promise<Preferences> {
  return apiFetch<Preferences>("/api/settings/preferences", {
    method: "PUT",
    body: JSON.stringify(updates),
  });
}

export async function fetchMonthlyOverview(
  monthKey: string,
  accountId?: number | null,
  wallet?: string
): Promise<MonthlyOverview> {
  const params = new URLSearchParams({ month_key: monthKey });
  if (accountId !== undefined && accountId !== null) params.set("account_id", String(accountId));
  if (wallet && wallet !== "Semua") params.set("wallet", wallet);
  return apiFetch<MonthlyOverview>(`/api/monthly-overview?${params.toString()}`);
}

export async function fetchGoals(status?: string, accountId?: number | null): Promise<GoalItem[]> {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (accountId !== undefined && accountId !== null) params.set("account_id", String(accountId));
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await apiFetch<{ items: GoalItem[] }>(`/api/goals${qs}`);
  return res.items;
}

export async function createGoalApi(payload: {
  name: string;
  target_amount: number;
  current_amount?: number;
  target_date?: string | null;
  color?: string;
  currency?: string;
  account_id?: number;
  memo?: string;
}): Promise<GoalItem> {
  const res = await apiFetch<{ item: GoalItem }>("/api/goals", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return res.item;
}

export interface MonthlyTrendPoint {
  month_key: string;
  label: string;
  income: number;
  expense: number;
  net: number;
}

export async function fetchMonthlyTrend(
  endMonth: string,
  months = 6,
  accountId?: number | null
): Promise<MonthlyTrendPoint[]> {
  const params = new URLSearchParams({
    end_month: endMonth,
    months: String(months),
  });
  if (accountId !== undefined && accountId !== null) {
    params.set("account_id", String(accountId));
  }
  const res = await apiFetch<{ items: MonthlyTrendPoint[] }>(
    `/api/monthly-trend?${params.toString()}`
  );
  return res.items || [];
}

export async function updateGoalApi(
  goalId: number,
  payload: Partial<{
    name: string;
    target_amount: number;
    current_amount: number;
    target_date: string | null;
    color: string;
    currency: string;
    status: string;
    memo: string;
  }>
): Promise<GoalItem> {
  const res = await apiFetch<{ item: GoalItem }>(`/api/goals/${goalId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return res.item;
}

export async function resetFinancialDataApi(payload: {
  scope: "account" | "all";
  account_id?: number | null;
  reset_wallet_balances?: boolean;
  mode?: "standard" | "transactions_only" | "full";
  current_secret?: string;
}): Promise<{ reset: boolean; counts: Record<string, number> }> {
  return apiFetch<{ reset: boolean; counts: Record<string, number> }>(
    "/api/settings/reset-data",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function contributeGoalApi(
  goalId: number,
  amount: number,
  opts?: { wallet_name?: string; record_transaction?: boolean; category?: string }
): Promise<GoalItem & { transaction_recorded?: boolean; wallet_name?: string }> {
  const res = await apiFetch<{
    item: GoalItem & { transaction_recorded?: boolean; wallet_name?: string };
  }>(`/api/goals/${goalId}/contribute`, {
    method: "POST",
    body: JSON.stringify({
      amount,
      ...(opts?.wallet_name ? { wallet_name: opts.wallet_name } : {}),
      ...(opts?.record_transaction !== undefined
        ? { record_transaction: opts.record_transaction }
        : {}),
      ...(opts?.category ? { category: opts.category } : {}),
    }),
  });
  return res.item;
}

export interface TransactionTemplate {
  id: string;
  name: string;
  type: "Expense" | "Income" | "Transfer";
  category: string;
  subcategory: string;
  amount: number;
  memo: string;
  wallet_raw: string;
}

export async function fetchTransactionTemplates(): Promise<TransactionTemplate[]> {
  const res = await apiFetch<{ items: TransactionTemplate[] }>("/api/transaction-templates");
  return res.items || [];
}

export async function createTransactionTemplate(
  payload: Omit<TransactionTemplate, "id">
): Promise<TransactionTemplate[]> {
  const res = await apiFetch<{ items: TransactionTemplate[] }>("/api/transaction-templates", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return res.items || [];
}

export async function deleteTransactionTemplate(
  templateId: string
): Promise<TransactionTemplate[]> {
  const res = await apiFetch<{ items: TransactionTemplate[] }>(
    `/api/transaction-templates/${encodeURIComponent(templateId)}`,
    { method: "DELETE" }
  );
  return res.items || [];
}

export interface MemoSuggestion {
  memo: string;
  type: "Expense" | "Income" | "Transfer";
  category: string;
  subcategory: string;
  wallet_raw: string;
  source_wallet: string;
  target_wallet: string;
  last_amount: number;
  use_count: number;
}

export async function fetchMemoSuggestions(
  q: string,
  txType?: string,
  accountId?: number | null,
  limit = 3
): Promise<MemoSuggestion[]> {
  const params = new URLSearchParams({ q, limit: String(limit) });
  if (txType) params.set("tx_type", txType);
  if (accountId !== undefined && accountId !== null) {
    params.set("account_id", String(accountId));
  }
  const res = await apiFetch<{ items: MemoSuggestion[] }>(
    `/api/transactions/memo-suggestions?${params.toString()}`
  );
  return res.items || [];
}

export async function bulkMutateTransactionsApi(payload: {
  tx_ids: number[];
  action: "delete" | "set_category" | "set_wallet";
  category?: string;
  subcategory?: string;
  wallet_raw?: string;
}): Promise<{ affected: number; skipped: number }> {
  return apiFetch<{ affected: number; skipped: number }>("/api/transactions/bulk", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function deleteGoalApi(goalId: number): Promise<void> {
  await apiFetch(`/api/goals/${goalId}`, { method: "DELETE" });
}

export async function deleteCategory(
  name: string
): Promise<{ deleted: boolean; in_use_transactions: number; items: string[] }> {
  return apiFetch<{ deleted: boolean; in_use_transactions: number; items: string[] }>(
    `/api/categories/${encodeURIComponent(name)}`,
    { method: "DELETE" }
  );
}

export async function fetchWallets(
  activeOnly = false,
  includeArchived = true,
  accountId?: number | null
): Promise<WalletBalance[]> {
  const params = new URLSearchParams({
    active_only: activeOnly ? "true" : "false",
    include_archived: includeArchived ? "true" : "false",
  });
  if (accountId !== undefined && accountId !== null) params.set("account_id", String(accountId));
  const res = await apiFetch<{ items: WalletBalance[] }>(`/api/wallets?${params.toString()}`);
  return res.items;
}

export async function createWallet(
  name: string,
  initialBalance = 0,
  color?: string,
  icon?: string,
  opts?: { account_id?: number; exclude_from_balance?: boolean; is_archived?: boolean }
): Promise<{ saved: boolean }> {
  return apiFetch<{ saved: boolean }>("/api/wallets", {
    method: "POST",
    body: JSON.stringify({
      name,
      initial_balance: initialBalance,
      is_active: true,
      ...(color ? { color } : {}),
      ...(icon ? { icon } : {}),
      ...(opts?.account_id !== undefined ? { account_id: opts.account_id } : {}),
      ...(opts?.exclude_from_balance !== undefined
        ? { exclude_from_balance: opts.exclude_from_balance }
        : {}),
      ...(opts?.is_archived !== undefined ? { is_archived: opts.is_archived } : {}),
    }),
  });
}

export async function updateWallet(
  walletId: number,
  payload: {
    initial_balance: number;
    is_active: boolean;
    color?: string;
    icon?: string;
    account_id?: number;
    exclude_from_balance?: boolean;
    is_archived?: boolean;
    sort_order?: number;
  }
): Promise<{ updated: boolean }> {
  return apiFetch<{ updated: boolean }>(`/api/wallets/${walletId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function reorderWalletsApi(orderedIds: number[]): Promise<WalletBalance[]> {
  const res = await apiFetch<{ items: WalletBalance[] }>("/api/wallets/reorder", {
    method: "PUT",
    body: JSON.stringify({ ordered_ids: orderedIds }),
  });
  return res.items;
}

export async function deleteWallet(walletId: number): Promise<{ deleted: boolean }> {
  return apiFetch<{ deleted: boolean }>(`/api/wallets/${walletId}`, {
    method: "DELETE",
  });
}

let _activeAccountId: number | null = (() => {
  try {
    const raw = localStorage.getItem("mc_active_account_id");
    const parsed = raw ? Number(raw) : NaN;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
})();

export function setApiActiveAccountId(accountId: number | null): void {
  _activeAccountId = accountId && accountId > 0 ? accountId : null;
  try {
    if (_activeAccountId) {
      localStorage.setItem("mc_active_account_id", String(_activeAccountId));
    } else {
      localStorage.removeItem("mc_active_account_id");
    }
  } catch {
    // ignore
  }
}

export function getApiActiveAccountId(): number | null {
  return _activeAccountId;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipGlobalLoading?: boolean } = {}
): Promise<T> {
  const { skipGlobalLoading, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (!(fetchOptions.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const savedTok = localStorage.getItem("lokafin_token");
  if (savedTok && !headers.has("X-LokaFin-Token")) {
    headers.set("X-LokaFin-Token", savedTok);
  }
  if (_activeAccountId && !headers.has("X-Account-Id")) {
    headers.set("X-Account-Id", String(_activeAccountId));
  }

  const method = (fetchOptions.method || "GET").toUpperCase();
  const isMutation = method !== "GET" && method !== "HEAD";
  const stopLoading =
    isMutation && !skipGlobalLoading
      ? beginGlobalLoading(
          method === "DELETE" ? "Menghapus data..." : "Menyimpan data..."
        )
      : () => {};

  try {
    const res = await fetch(path, {
      ...fetchOptions,
      headers,
      credentials: "include",
    });

    if (!res.ok) {
      let msg = res.statusText;
      try {
        const errData = await res.json();
        msg = errData.detail || msg;
      } catch {
        // ignore non-json error
      }
      throw new ApiError(res.status, msg);
    }

    return res.json() as Promise<T>;
  } finally {
    stopLoading();
  }
}

export async function postTransactionIdempotent(
  payload: Record<string, unknown>,
  label = "Transaksi",
  options?: { signal?: AbortSignal }
): Promise<{ inserted: number; skipped: number; queued?: boolean; idempotencyKey: string }> {
  const idemKey = generateIdempotencyKey("tx");
  try {
    const res = await apiFetch<{
      inserted: number;
      skipped: number;
      idempotent_replay?: boolean;
    }>("/api/transactions", {
      method: "POST",
      headers: { "Idempotency-Key": idemKey },
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
    return { ...res, queued: false, idempotencyKey: idemKey };
  } catch (err) {
    // Only queue when offline / network unreachable (not AbortError or HTTP 4xx/5xx validation errors)
    if (
      err instanceof ApiError ||
      options?.signal?.aborted ||
      (err instanceof DOMException && err.name === "AbortError")
    ) {
      throw err;
    }
    enqueueOfflineMutation({
      idempotencyKey: idemKey,
      path: "/api/transactions",
      method: "POST",
      body: payload,
      label,
      createdAt: new Date().toISOString(),
    });
    return { inserted: 0, skipped: 0, queued: true, idempotencyKey: idemKey };
  }
}

export async function fetchTransactionAttachment(
  txId: number
): Promise<TransactionAttachment | null> {
  const res = await apiFetch<{
    has_receipt: boolean;
    attachment: TransactionAttachment | null;
  }>(`/api/transactions/${txId}/attachment`);
  return res.attachment || null;
}

export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const headers = new Headers();
  const savedTok = localStorage.getItem("lokafin_token");
  if (savedTok) headers.set("X-LokaFin-Token", savedTok);

  const res = await fetch(path, { headers, credentials: "include" });
  if (!res.ok) {
    throw new ApiError(res.status, "Gagal mengunduh file.");
  }
  const disp = res.headers.get("Content-Disposition") || "";
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
