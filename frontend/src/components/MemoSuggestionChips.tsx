import React, { useEffect, useState } from "react";
import { History } from "lucide-react";
import { fetchMemoSuggestions, MemoSuggestion } from "../lib/api";

interface MemoSuggestionChipsProps {
  query: string;
  active: boolean;
  txType: "Expense" | "Income" | "Transfer";
  accountId?: number | null;
  onSelect: (item: MemoSuggestion) => void;
}

export const MemoSuggestionChips: React.FC<MemoSuggestionChipsProps> = ({
  query,
  active,
  txType,
  accountId = null,
  onSelect,
}) => {
  const [items, setItems] = useState<MemoSuggestion[]>([]);
  const [dismissedForQuery, setDismissedForQuery] = useState<string | null>(null);

  const trimmed = query.trim();

  useEffect(() => {
    if (!active || trimmed.length < 2) {
      setItems([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      fetchMemoSuggestions(trimmed, txType, accountId, 3)
        .then((res) => {
          if (!cancelled) {
            setItems(res);
          }
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, trimmed, txType, accountId]);

  if (!active || trimmed.length < 2 || dismissedForQuery === trimmed || items.length === 0) {
    return null;
  }

  return (
    <div className="flex gap-1.5 overflow-x-auto pt-0.5 pb-0.5">
      {items.map((item) => {
        const meta =
          item.type === "Transfer"
            ? item.wallet_raw
            : `${item.subcategory || item.category} · ${item.source_wallet || item.wallet_raw}`;
        return (
          <button
            key={`${item.memo}-${item.type}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDismissedForQuery(item.memo.trim());
              onSelect(item);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-1 text-[11px] font-medium text-teal-900 transition hover:bg-teal-100"
          >
            <History className="h-3 w-3 shrink-0 text-teal-700" />
            <span className="max-w-[9rem] truncate font-semibold">{item.memo}</span>
            <span className="max-w-[9rem] truncate text-[10px] opacity-75">· {meta}</span>
          </button>
        );
      })}
    </div>
  );
};
