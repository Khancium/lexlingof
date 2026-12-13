"use client";

import Link from "next/link";
import { useAuthStore } from "@/lib/store";

/**
 * The landing page is a Server Component (it fetches corpus stats), but
 * whether someone's logged in is client-only state (the Zustand auth store)
 * -- this is the one bit of its header that needs to read it, so a logged-in
 * visitor sees "Dashboard" instead of "Log In"/"Register", which otherwise
 * reads as having been signed out even though the session is untouched.
 */
export function LandingHeaderActions() {
  const user = useAuthStore((state) => state.user);

  if (user) {
    return (
      <Link href="/dashboard" className="btn-duo bg-brand px-4 py-2 text-sm font-semibold text-ink-inverted hover:bg-brand-dark">
        Go to Dashboard
      </Link>
    );
  }

  return (
    <>
      <Link href="/login" className="rounded-full px-4 py-2 text-sm font-medium text-ink-muted hover:text-ink">
        Log In
      </Link>
      <Link href="/register" className="btn-duo bg-brand px-4 py-2 text-sm font-semibold text-ink-inverted hover:bg-brand-dark">
        Register
      </Link>
    </>
  );
}
