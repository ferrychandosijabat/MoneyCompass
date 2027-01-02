import React from "react";
import { Loader2 } from "lucide-react";

interface PageLoadingBannerProps {
  label?: string;
}

/** Compact inline indicator shown when refreshing a page that already has data rendered. */
export const PageLoadingBanner: React.FC<PageLoadingBannerProps> = ({
  label = "Memuat data...",
}) => (
  <div className="flex items-center justify-center gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3 py-2 text-xs font-semibold text-teal-800">
    <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700" />
    <span>{label}</span>
  </div>
);

interface PageLoadingSkeletonProps {
  label?: string;
  count?: number;
  variant?: "grid" | "list";
  columnsClass?: string;
}

/** Initial-load skeleton shown before data arrives so empty states are not mistaken for deleted data. */
export const PageLoadingSkeleton: React.FC<PageLoadingSkeletonProps> = ({
  label = "Memuat data...",
  count = 4,
  variant = "grid",
  columnsClass = "sm:grid-cols-2 lg:grid-cols-3",
}) => (
  <div className="space-y-3" role="status" aria-live="polite">
    <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
      <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
      <span>{label}</span>
    </div>
    <div
      className={
        variant === "grid"
          ? `grid grid-cols-1 gap-4 ${columnsClass}`
          : "space-y-3"
      }
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="animate-pulse rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 shrink-0 rounded-xl bg-slate-200" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-3.5 w-2/3 rounded bg-slate-200" />
              <div className="h-2.5 w-1/2 rounded bg-slate-200" />
            </div>
          </div>
          <div className="mt-4 h-5 w-1/2 rounded bg-slate-200" />
          <div className="mt-3 h-2.5 w-full rounded-full bg-slate-200" />
        </div>
      ))}
    </div>
  </div>
);
