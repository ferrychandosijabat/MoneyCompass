import { CategoryDetail } from "./api";

export function formatNowDisplay(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const h = d.getHours() % 12 || 12;
  const min = String(d.getMinutes()).padStart(2, "0");
  const ampm = d.getHours() < 12 ? "AM" : "PM";
  return `${mm}/${dd}/${d.getFullYear()}, ${h}:${min} ${ampm}`;
}

export function mergeCategoriesWithDetails(
  catDetails: CategoryDetail[],
  categories: string[],
  options?: { excludeTransfer?: boolean }
): CategoryDetail[] {
  const excludeTransfer = options?.excludeTransfer ?? true;
  const byName = new Map<string, CategoryDetail>();
  for (const c of catDetails) {
    if (excludeTransfer && c.name === "Transfer") continue;
    byName.set(c.name, c);
  }
  for (const name of categories) {
    if (excludeTransfer && name === "Transfer") continue;
    if (!byName.has(name)) {
      byName.set(name, {
        name,
        color: "#0F766E",
        icon: "tag",
        type: name === "Savings Interest" ? "INCOME" : "EXPENSE",
        subcategories: [],
        tx_count: 0,
        expense_count: 0,
        income_count: 0,
        total_expense: 0,
        total_income: 0,
        net_amount: 0,
        expense_share_pct: 0,
        rule_count: 0,
        is_deletable: false,
      });
    }
  }
  return Array.from(byName.values());
}

export function resolveTransactionIconBg(
  tx: {
    type: string;
    category: string;
    source_wallet: string;
    wallet_raw: string;
  },
  categoryStyles?: Record<string, { color: string; icon: string }>,
  walletStyles?: Record<string, { color: string; icon: string }>
): string {
  if (tx.type === "Transfer") {
    return walletStyles?.[tx.source_wallet]?.color || "#0284C7";
  }
  const catColor = categoryStyles?.[tx.category]?.color;
  const walletColor =
    walletStyles?.[tx.source_wallet]?.color ||
    walletStyles?.[tx.wallet_raw]?.color;
  const isDefaultTeal = (c?: string) => {
    const up = (c || "").trim().toUpperCase();
    return !up || up === "#0F766E" || up === "#0D9488";
  };

  if (!isDefaultTeal(catColor)) {
    return catColor!;
  }
  if (!isDefaultTeal(walletColor)) {
    return walletColor!;
  }
  return catColor || walletColor || "#475569";
}
