"use client";

import Link from "next/link";
import { useAuthStore } from "@/lib/store";

/**
 * Used on standalone pages (Mission, Terms) reachable from inside the
 * authenticated app. Linking to "/" unconditionally sent a logged-in user to
 * the public marketing page, which always shows "Log In"/"Register" -- that
 * read as "it logged me out" even though the session itself was untouched.
 * Routes a logged-in user back to the app instead.
 */
export function BackToLexlingoLink() {
  const user = useAuthStore((state) => state.user);

  return (
    <Link href={user ? "/dashboard" : "/"} className="text-sm font-medium text-brand hover:underline">
      ← Back to Lexlingo
    </Link>
  );
}
