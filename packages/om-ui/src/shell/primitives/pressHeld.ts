// SPDX-License-Identifier: MPL-2.0
import { useEffect, useState } from "react";

/** How long after the pointer lifts a press still counts, where no click follows it (dragged off). On touch the click can come in a later task than the lift. */
const CLICK_AFTER_LIFT_MS = 500;

/**
 * Something to keep as it was from the moment of a press until that press is over, so nothing moves under a finger and loses the tap.
 * Call `hold` on pointer down; `held` is null again after the click (or once the press turns into a scroll or ends without one).
 */
export function usePressHeld<T>(): readonly [T | null, (value: T) => void] {
  const [held, setHeld] = useState<T | null>(null);
  useEffect(() => {
    if (held === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = (): void => { setHeld(null); };
    const lifted = (): void => { timer = setTimeout(release, CLICK_AFTER_LIFT_MS); };
    // `click` is heard on the window, after the control's own handler has run. `pointercancel` is a press that became a scroll.
    window.addEventListener("pointerup", lifted);
    window.addEventListener("pointercancel", release);
    window.addEventListener("click", release);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerup", lifted);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("click", release);
    };
  }, [held]);
  return [held, setHeld];
}
