import React, { useEffect, useRef, useState } from "react";

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
}

/**
 * Reusable mobile-friendly BottomSheet with a visible drag-down handle.
 * Dragging the sheet down past 50% of its height closes it automatically.
 */
export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  onClose,
  children,
  className = "",
}) => {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const startYRef = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!open) {
      setDragY(0);
      setDragging(false);
      startYRef.current = null;
    }
  }, [open]);

  if (!open) return null;

  const beginDrag = (clientY: number) => {
    startYRef.current = clientY;
    setDragging(true);
  };

  const moveDrag = (clientY: number) => {
    if (startYRef.current === null) return;
    const delta = Math.max(0, clientY - startYRef.current);
    setDragY(delta);
  };

  const endDrag = () => {
    if (startYRef.current === null) return;
    const height = sheetRef.current?.offsetHeight || 400;
    const shouldClose = dragY >= height * 0.5;
    startYRef.current = null;
    setDragging(false);
    if (shouldClose) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 px-4 pb-0 pt-4 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
          transition: dragging ? "none" : "transform 180ms ease-out",
        }}
        className={`w-full max-w-md rounded-t-2xl border border-b-0 border-slate-200 bg-white shadow-2xl sm:rounded-2xl sm:border-b ${className}`}
      >
        {/* Drag-down handle indicator (>= 50% down to dismiss) */}
        <div
          role="button"
          tabIndex={0}
          aria-label="Geser ke bawah untuk menutup"
          onTouchStart={(e) => beginDrag(e.touches[0].clientY)}
          onTouchMove={(e) => moveDrag(e.touches[0].clientY)}
          onTouchEnd={endDrag}
          onTouchCancel={endDrag}
          onPointerDown={(e) => {
            if (e.pointerType === "mouse") {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              beginDrag(e.clientY);
            }
          }}
          onPointerMove={(e) => {
            if (e.pointerType === "mouse" && dragging) {
              moveDrag(e.clientY);
            }
          }}
          onPointerUp={(e) => {
            if (e.pointerType === "mouse" && dragging) {
              endDrag();
            }
          }}
          className="flex cursor-grab touch-none flex-col items-center pb-1 pt-2.5 active:cursor-grabbing"
        >
          <span className="h-1.5 w-11 rounded-full bg-slate-300 dark:bg-slate-600" />
        </div>
        {children}
      </div>
    </div>
  );
};
