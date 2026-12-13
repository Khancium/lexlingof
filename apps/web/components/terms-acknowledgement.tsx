"use client";

import { useState } from "react";

/**
 * Clause 37's acknowledgement checklist, rendered as real checkboxes instead
 * of inert text. Every individual item starts ticked (there's nothing to
 * actively decide on them), but the master "Agree to all" box -- the last
 * item in `items` -- starts unticked and is the only thing that actually
 * finalises agreement; ticking it forces every item on, and unticking any
 * single item while it's on undoes it again.
 */
export function TermsAcknowledgement({
  items,
  onAgreedChange,
}: {
  items: string[] | null | undefined;
  onAgreedChange?: (agreed: boolean) => void;
}) {
  // Defensive against a stale backend that predates this field (e.g. a
  // frontend deploy that landed before its matching backend deploy) --
  // degrade to nothing rendered rather than crashing the whole page.
  const safeItems = items ?? [];
  const subItems = safeItems.slice(0, -1);
  const masterLabel = safeItems[safeItems.length - 1];

  const [checked, setChecked] = useState<boolean[]>(() => subItems.map(() => true));
  const [agreed, setAgreed] = useState(false);

  if (safeItems.length === 0) return null;

  function toggleSub(index: number) {
    const next = checked.map((c, i) => (i === index ? !c : c));
    setChecked(next);
    if (agreed && next.some((c) => !c)) {
      setAgreed(false);
      onAgreedChange?.(false);
    }
  }

  function toggleMaster() {
    const next = !agreed;
    setAgreed(next);
    if (next) setChecked(subItems.map(() => true));
    onAgreedChange?.(next);
  }

  return (
    <div className="space-y-2">
      {subItems.map((label, i) => (
        <label key={i} className="flex items-start gap-2 text-sm text-ink-muted">
          <input
            type="checkbox"
            checked={checked[i]}
            onChange={() => toggleSub(i)}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-border"
          />
          <span>{label}</span>
        </label>
      ))}
      <label className="flex items-start gap-2 pt-1 text-sm font-semibold text-ink">
        <input
          type="checkbox"
          checked={agreed}
          onChange={toggleMaster}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-border"
        />
        <span>{masterLabel}</span>
      </label>
    </div>
  );
}
