import Link from "next/link";
import { api } from "@/lib/api";
import { TermsAcknowledgement } from "@/components/terms-acknowledgement";
import { formatEffectiveDate, renderTermsContent } from "@/components/terms-content";
import Footer from "@/components/footer";

export const dynamic = "force-dynamic";

async function getTerms() {
  try {
    return await api.terms.get();
  } catch {
    return null;
  }
}

export default async function TermsPage() {
  const terms = await getTerms();

  return (
    <div className="min-h-screen bg-surface-muted">
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-10">
        <Link href="/" className="text-sm font-medium text-brand hover:underline">
          ← Back to Lexlingo
        </Link>

        <div className="card-duo space-y-3 rounded-3xl border border-border bg-surface p-8 shadow-sm">
          {terms ? (
            <>
              {renderTermsContent(terms.content.replace("{{EFFECTIVE_DATE}}", formatEffectiveDate()))}
              <TermsAcknowledgement items={terms.acknowledgementItems} />
            </>
          ) : (
            <p className="text-sm text-danger-dark">Could not load the Terms and Conditions right now -- please try again shortly.</p>
          )}
        </div>
      </div>

      <Footer />
    </div>
  );
}
