import Link from "next/link";
import Script from "next/script";
import Footer from "@/components/footer";

export const metadata = {
  title: "Our Mission | Lexlingo",
  description: "Why Lexlingo exists, and how to support it.",
};

export default function MissionPage() {
  return (
    <div className="min-h-screen bg-surface-muted text-ink">
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-10">
        <Link href="/" className="text-sm font-medium text-brand hover:underline">
          ← Back to Lexlingo
        </Link>

        <div className="card-duo space-y-4 rounded-3xl border border-border bg-surface p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-ink">Our Mission</h1>
          <p className="text-sm leading-relaxed text-ink-muted">
            Lexlingo exists to document, preserve, revitalise and advance low-resource languages and their dialects,
            beginning with Pashto, by building open, high-quality, community-sourced language resources.
          </p>
          <p className="text-sm leading-relaxed text-ink-muted">
            Every word recorded, sentence translated and scene described is a small act of preservation -- a gift
            from one speaker to everyone who comes after them. We believe language technology should serve the
            communities mainstream tools have underserved, not just the languages that already have the most data.
          </p>
          <p className="text-sm leading-relaxed text-ink-muted">
            Lexlingo is run as a non-profit, volunteer-powered project. Running the platform -- hosting, storage,
            review, and the slow work of building dictionaries and datasets by hand -- costs real money, and
            donations go directly toward keeping it free and open for contributors and researchers alike.
          </p>
        </div>

        <div className="card-duo space-y-3 rounded-3xl border border-border bg-surface p-8 text-center shadow-sm">
          <h2 className="text-lg font-bold text-ink">Support Our Mission</h2>
          <p className="text-sm text-ink-muted">
            If Lexlingo's work means something to you, a small donation helps us keep documenting languages that
            would otherwise go unrecorded.
          </p>
          {/* Buy Me a Coffee's widget renders itself as a floating button -- it
             mounts into this page only (next/script removes it again on
             navigating away) rather than site-wide. */}
          <Script
            data-name="BMC-Widget"
            data-cfasync="false"
            src="https://cdnjs.buymeacoffee.com/1.0.0/widget.prod.min.js"
            data-id="khancium"
            data-description="Support me on Buy me a coffee!"
            data-message="Support our Mission!"
            data-color="#FF813F"
            data-position="Right"
            data-x_margin="18"
            data-y_margin="18"
            strategy="afterInteractive"
          />
        </div>
      </div>

      <Footer />
    </div>
  );
}
