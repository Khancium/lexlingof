import Link from "next/link";

/** Shared across the public landing page and every authenticated app page (not the internal /admin area). */
export default function Footer() {
  return (
    <footer className="border-t border-border bg-surface">
      <div className="mx-auto flex max-w-6xl flex-col items-center gap-4 px-4 py-8 text-center sm:px-6">
        <div className="space-y-1">
          <p className="font-bold text-ink">Lexlingo is a volunteer-powered, non-profit effort.</p>
          <p className="text-sm text-ink-muted">
            Every recording you make helps keep a language alive -- and so does every donation.
          </p>
        </div>

        <Link href="/mission" className="btn-duo bg-brand px-6 py-3 font-semibold text-ink-inverted hover:bg-brand-dark">
          ☕ Support Our Mission
        </Link>

        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-ink-muted">
          <Link href="/mission" className="hover:text-ink hover:underline">
            Mission
          </Link>
          <Link href="/terms" className="hover:text-ink hover:underline">
            Terms and Conditions
          </Link>
          <a href="mailto:makbdb@gmail.com" className="hover:text-ink hover:underline">
            Contact
          </a>
        </div>

        <p className="text-xs text-ink-muted">© {new Date().getFullYear()} Lexlingo</p>
      </div>
    </footer>
  );
}
