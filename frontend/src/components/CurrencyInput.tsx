import React, { useLayoutEffect, useRef } from "react";

export function formatCurrencyInputDisplay(
  raw: string | number | null | undefined,
  allowNegative = false
): string {
  if (raw === null || raw === undefined) return "";
  const str = String(raw).trim();
  if (!str) return "";

  const isNeg = allowNegative && str.startsWith("-");
  const unsigned = isNeg ? str.slice(1) : str;
  const dotIdx = unsigned.indexOf(".");
  const rawInt = dotIdx >= 0 ? unsigned.slice(0, dotIdx) : unsigned;
  const rawDec = dotIdx >= 0 ? unsigned.slice(dotIdx + 1) : null;

  const digits = rawInt.replace(/\D/g, "");
  if (!digits && rawDec === null) return isNeg ? "-" : "";

  const normalizedInt = digits.replace(/^0+(?=\d)/, "");
  const formattedInt = normalizedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

  if (rawDec !== null) {
    const cleanDec = rawDec.replace(/\D/g, "").slice(0, 2);
    return `${isNeg ? "-" : ""}${formattedInt || "0"},${cleanDec}`;
  }
  return `${isNeg ? "-" : ""}${formattedInt}`;
}

export function parseCurrencyInputRaw(display: string, allowNegative = false): string {
  const trimmed = display.trim();
  if (!trimmed) return "";

  const isNeg = allowNegative && trimmed.startsWith("-");
  // Remove Indonesian thousand separators and whitespace
  const noDots = trimmed.replace(/\./g, "").replace(/\s+/g, "");
  const withoutSign = noDots.replace(/-/g, "");

  const commaIdx = withoutSign.indexOf(",");
  if (commaIdx >= 0) {
    const intPart = withoutSign.slice(0, commaIdx).replace(/\D/g, "");
    const decPart = withoutSign.slice(commaIdx + 1).replace(/\D/g, "").slice(0, 2);
    const normInt = intPart.replace(/^0+(?=\d)/, "") || "0";
    return `${isNeg ? "-" : ""}${normInt}.${decPart}`;
  }

  const digits = withoutSign.replace(/\D/g, "");
  if (!digits) return isNeg ? "-" : "";
  const normInt = digits.replace(/^0+(?=\d)/, "");
  return `${isNeg ? "-" : ""}${normInt}`;
}

function countDigitsBefore(text: string, caretPos: number): number {
  let count = 0;
  for (let i = 0; i < Math.min(caretPos, text.length); i++) {
    const ch = text[i];
    if ((ch >= "0" && ch <= "9") || ch === "," || ch === "-") {
      count += 1;
    }
  }
  return count;
}

function caretPosForDigitCount(formatted: string, targetCount: number): number {
  if (targetCount <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    const ch = formatted[i];
    if ((ch >= "0" && ch <= "9") || ch === "," || ch === "-") {
      seen += 1;
      if (seen === targetCount) {
        return i + 1;
      }
    }
  }
  return formatted.length;
}

export interface CurrencyInputProps {
  value: string | number;
  onValueChange: (rawValue: string) => void;
  allowNegative?: boolean;
  placeholder?: string;
  className?: string;
  required?: boolean;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  onFocus?: React.FocusEventHandler<HTMLInputElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
}

export const CurrencyInput: React.FC<CurrencyInputProps> = ({
  value,
  onValueChange,
  allowNegative = false,
  placeholder = "0",
  className = "",
  required,
  disabled,
  id,
  "aria-label": ariaLabel,
  onFocus,
  onBlur,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pendingDigitCaretRef = useRef<number | null>(null);
  const formatted = formatCurrencyInputDisplay(value, allowNegative);

  useLayoutEffect(() => {
    const target = pendingDigitCaretRef.current;
    if (target === null || !inputRef.current) return;
    pendingDigitCaretRef.current = null;
    const nextPos = caretPosForDigitCount(formatted, target);
    try {
      inputRef.current.setSelectionRange(nextPos, nextPos);
    } catch {
      // ignore if input is not selectable
    }
  }, [formatted]);

  return (
    <input
      ref={inputRef}
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={ariaLabel}
      value={formatted}
      placeholder={placeholder}
      required={required}
      disabled={disabled}
      onFocus={onFocus}
      onBlur={onBlur}
      onChange={(e) => {
        const rawInput = e.target.value;
        const caret = e.target.selectionStart ?? rawInput.length;
        pendingDigitCaretRef.current = countDigitsBefore(rawInput, caret);
        onValueChange(parseCurrencyInputRaw(rawInput, allowNegative));
      }}
      className={className}
    />
  );
};
