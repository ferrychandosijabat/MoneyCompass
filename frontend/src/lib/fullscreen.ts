import { useEffect, useState } from "react";

let activeCount = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

/** Hide app header and navigation bars while a full-page add/edit/picker view is mounted. */
export function useFullscreenPage(active = true): void {
  useEffect(() => {
    if (!active) return;
    activeCount += 1;
    notify();
    return () => {
      activeCount = Math.max(0, activeCount - 1);
      notify();
    };
  }, [active]);
}

/** Subscribe to whether any full-page add/edit view is currently active. */
export function useIsFullscreenPage(): boolean {
  const [isFs, setIsFs] = useState(activeCount > 0);
  useEffect(() => {
    const sync = () => setIsFs(activeCount > 0);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return isFs;
}
