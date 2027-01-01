import React from "react";
import { CurrencyInput } from "./CurrencyInput";

const FEE_PRESETS: { label: string; value: string }[] = [
  { label: "Gratis", value: "" },
  { label: "1.000", value: "1000" },
  { label: "2.500", value: "2500" },
  { label: "6.500", value: "6500" },
];

interface TransferFeeFieldProps {
  value: string;
  onChange: (raw: string) => void;
  compact?: boolean;
}

export const TransferFeeField: React.FC<TransferFeeFieldProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const normalizedVal = value === "0" ? "" : value;

  return (
    <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className={compact ? "text-[11px] font-semibold text-slate-700" : "text-xs font-semibold text-slate-700"}>
          Biaya Admin (Opsional)
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {FEE_PRESETS.map((preset) => {
            const active = normalizedVal === preset.value;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => onChange(preset.value)}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold transition ${
                  active
                    ? "border-teal-700 bg-teal-700 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>
      <CurrencyInput
        value={value}
        onValueChange={onChange}
        placeholder="0 (kosongkan jika gratis)"
        className={`w-full rounded-lg border border-slate-300 bg-white px-2.5 font-semibold ${
          compact ? "py-1.5 text-xs" : "py-2 text-sm"
        }`}
      />
    </div>
  );
};
