import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Loader2 } from "lucide-react";
import { BottomSheet } from "./BottomSheet";
import { OptionSelect } from "./OptionSelect";

export interface ReorderableItem {
  key: string;
  label: string;
  color?: string;
  iconNode?: React.ReactNode;
}

interface ReorderListSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  items: ReorderableItem[];
  onSave: (orderedKeys: string[]) => Promise<void>;
}

export const ReorderListSheet: React.FC<ReorderListSheetProps> = ({
  open,
  onClose,
  title,
  items,
  onSave,
}) => {
  const [list, setList] = useState<ReorderableItem[]>(items);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setList(items);
    }
  }, [open, items]);

  const moveTo = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= list.length || fromIdx === toIdx) return;
    setList((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const posOptions = list.map((_, idx) => ({
    value: String(idx + 1),
    label: `Posisi #${idx + 1}`,
  }));

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(list.map((it) => it.key));
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={() => !saving && onClose()}
      className="max-h-[85dvh]"
    >
      <div className="space-y-3 px-4 pb-5 pt-2">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        <div className="space-y-2">
          {list.map((item, idx) => (
            <div
              key={item.key}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-2.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {item.iconNode && (
                  <span
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white"
                    style={{ backgroundColor: item.color || "#0F766E" }}
                  >
                    {item.iconNode}
                  </span>
                )}
                <span className="truncate text-sm font-semibold text-slate-900">
                  {item.label}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <OptionSelect
                  value={String(idx + 1)}
                  onChange={(val) => moveTo(idx, Number(val) - 1)}
                  options={posOptions}
                  title={`Pindah posisi: ${item.label}`}
                  ariaLabel={`Posisi ${item.label}`}
                  className="w-24 py-1"
                />
                <button
                  type="button"
                  disabled={idx === 0 || saving}
                  onClick={() => moveTo(idx, idx - 1)}
                  title="Naik"
                  aria-label={`Naikkan ${item.label}`}
                  className="rounded-lg border border-slate-300 bg-slate-50 p-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === list.length - 1 || saving}
                  onClick={() => moveTo(idx, idx + 1)}
                  title="Turun"
                  aria-label={`Turunkan ${item.label}`}
                  className="rounded-lg border border-slate-300 bg-slate-50 p-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Simpan Urutan
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
