import React, { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { BottomSheet } from "./BottomSheet";

export interface OptionItem {
  value: string;
  label: string;
  description?: string;
}

interface OptionSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: OptionItem[];
  title?: string;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export const OptionSelect: React.FC<OptionSelectProps> = ({
  value,
  onChange,
  options,
  title = "Pilih Opsi",
  placeholder = "Pilih...",
  className = "",
  ariaLabel,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel || title}
        onClick={() => setOpen(true)}
        className={`flex items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-xs font-medium text-slate-900 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button>

      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        className="max-h-[75dvh]"
      >
        <div className="space-y-1.5 px-4 pb-5 pt-2">
          <h3 className="mb-2 text-sm font-bold text-slate-900">{title}</h3>
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                  active
                    ? "border-teal-600 bg-teal-50 text-teal-900"
                    : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">
                    {opt.label}
                  </div>
                  {opt.description && (
                    <div className="truncate text-xs text-slate-500">
                      {opt.description}
                    </div>
                  )}
                </div>
                {active && (
                  <Check className="h-4 w-4 shrink-0 text-teal-700" />
                )}
              </button>
            );
          })}
        </div>
      </BottomSheet>
    </>
  );
};
