import React from "react";
import { RotateCcw, Search } from "lucide-react";

interface TransactionHistoryFilterBarProps {
  search: string;
  onSearchChange: (value: string) => void;
  txType: string;
  onTxTypeChange: (value: string) => void;
  includeTransfer?: boolean;
  hasExtraFilter?: boolean;
  onApply: () => void;
  onReset: () => void;
  placeholder?: string;
}

export const TransactionHistoryFilterBar: React.FC<
  TransactionHistoryFilterBarProps
> = ({
  search,
  onSearchChange,
  txType,
  onTxTypeChange,
  includeTransfer = true,
  hasExtraFilter = false,
  onApply,
  onReset,
  placeholder = "Cari memo...",
}) => {
  const isFiltered =
    search.trim().length > 0 || txType !== "Semua" || hasExtraFilter;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[10rem] flex-1 sm:flex-initial">
        <Search className="absolute left-2.5 top-2 h-4 w-4 text-slate-400" />
        <input
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onApply();
          }}
          placeholder={placeholder}
          className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-2.5 text-xs sm:w-48"
        />
      </div>
      <select
        value={txType}
        onChange={(e) => onTxTypeChange(e.target.value)}
        aria-label="Filter tipe transaksi"
        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
      >
        <option value="Semua">Semua Tipe</option>
        <option value="Expense">Expense</option>
        <option value="Income">Income</option>
        {includeTransfer && <option value="Transfer">Transfer</option>}
      </select>
      <button
        type="button"
        onClick={onApply}
        className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
      >
        Terapkan
      </button>
      {isFiltered && (
        <button
          type="button"
          onClick={onReset}
          aria-label="Reset filter"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reset</span>
        </button>
      )}
    </div>
  );
};
