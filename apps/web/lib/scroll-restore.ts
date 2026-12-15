import { useCallback, useEffect, useRef } from "react";

/**
 * These contribute pages swap the whole list out for a much shorter
 * "record" view via local state (not a real route change), so the browser
 * has no history entry of its own to restore scroll from -- going back just
 * lands wherever the record view's scrollY happened to be (usually near 0),
 * which reads as "it jumped to the top". Worse, going back also re-fetches
 * the list (same category/search, fresh data), so the restore can't happen
 * right away either -- it has to wait for that fetch to resolve, or it
 * scrolls into a still-loading (so still short) page and gets clamped back
 * to the top anyway.
 *
 * Usage: `saveScroll()` right before opening an item from the list,
 * `armRestore()` right when navigating back to the list (before its reload
 * kicks off), and call `restoreScrollWhenReady(!isLoadingTheList)` from a
 * `useEffect` watching that page's own loading flag -- it only actually
 * scrolls once a pending restore exists AND the list is done loading.
 */
export function useListScrollRestore() {
  const savedY = useRef<number | null>(null);
  const pendingRestore = useRef(false);
  // The reload effect and the restore effect are both scheduled by the same
  // setStep() call and run in the same passive-effects flush, so on that
  // first pass they both still see the PREVIOUS render's `loading` value
  // (false, from before the reload kicked off) -- a restore fired right then
  // gets immediately clamped back to 0 when the list collapses to its
  // loading placeholder a beat later, with no second chance to retry since
  // pendingRestore is already consumed. Requiring an actual loading=true
  // sighting since the last armRestore() closes that window: the restore
  // can only fire on the loading=false that follows a real loading=true.
  const sawLoadingSinceArm = useRef(false);

  const saveScroll = useCallback(() => {
    savedY.current = window.scrollY;
  }, []);

  const armRestore = useCallback(() => {
    pendingRestore.current = true;
    sawLoadingSinceArm.current = false;
  }, []);

  const restoreScrollWhenReady = useCallback((stepMatches: boolean, loading: boolean) => {
    if (!stepMatches) return;
    if (loading) {
      sawLoadingSinceArm.current = true;
      return;
    }
    if (!pendingRestore.current || !sawLoadingSinceArm.current) return;
    pendingRestore.current = false;
    const y = savedY.current;
    savedY.current = null;
    if (y == null) return;
    // A single scrollTo (even one deferred a frame or two) can get silently
    // undone by a layout shift landing in that same window -- repeating it
    // across several frames makes the restore land reliably regardless of
    // exactly when that shift settles.
    let frame = 0;
    const apply = () => {
      window.scrollTo(0, y);
      frame++;
      if (frame < 8) requestAnimationFrame(apply);
    };
    requestAnimationFrame(apply);
  }, []);

  return { saveScroll, armRestore, restoreScrollWhenReady };
}

/** Thin wrapper so call sites don't need their own useEffect boilerplate. */
export function useRestoreScrollWhenReady(
  restoreScrollWhenReady: (stepMatches: boolean, loading: boolean) => void,
  stepMatches: boolean,
  loading: boolean,
) {
  useEffect(() => {
    restoreScrollWhenReady(stepMatches, loading);
  }, [stepMatches, loading, restoreScrollWhenReady]);
}
