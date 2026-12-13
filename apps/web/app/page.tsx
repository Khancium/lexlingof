import Link from "next/link";
import { api, type CorpusStats } from "@/lib/api";
import Footer from "@/components/footer";

export const dynamic = "force-dynamic";

const MODULES = [
  {
    title: "Record Words",
    color: "bg-brand",
    description: "Record individual words in your language, 10 seconds at a time.",
  },
  {
    title: "Upload Audio",
    color: "bg-accent",
    description: "Share existing recordings of conversations and stories.",
  },
  {
    title: "Translate Sentences",
    color: "bg-secondary",
    description: "Translate and record sentences in your language, topic by topic.",
  },
  {
    title: "Describe Scenes",
    color: "bg-gem",
    description: "Describe what you see in an image, in your own words.",
  },
];

async function getStats(): Promise<CorpusStats | null> {
  try {
    return await api.corpus.getStats();
  } catch {
    return null;
  }
}

export default async function LandingPage() {
  const stats = await getStats();

  return (
    <div className="min-h-screen bg-surface-muted text-ink">
      <header className="border-b border-border bg-surface px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <span className="text-xl font-bold text-brand">Lexlingo</span>
          <div className="flex gap-3">
            <Link href="/login" className="rounded-full px-4 py-2 text-sm font-medium text-ink-muted hover:text-ink">
              Log In
            </Link>
            <Link href="/register" className="btn-duo bg-brand px-4 py-2 text-sm font-semibold text-ink-inverted hover:bg-brand-dark">
              Register
            </Link>
          </div>
        </div>
      </header>

      <section className="bg-gradient-to-br from-brand to-brand-dark px-4 py-16 text-center sm:px-6 sm:py-24">
        <div className="mx-auto max-w-4xl">
          <h1 className="text-4xl font-extrabold tracking-tight text-ink-inverted sm:text-6xl">Document Languages Together</h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-ink-inverted/90">
            Lexlingo is a community platform for recording, translating, and preserving under-documented languages --
            one word, sentence, and story at a time.
          </p>
          <Link
            href="/register"
            className="btn-duo-secondary btn-duo mt-10 inline-block bg-surface px-8 py-4 text-lg font-semibold text-brand shadow-sm transition hover:bg-surface-card"
          >
            Start Contributing
          </Link>
        </div>
      </section>

      <section className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-16 sm:grid-cols-2 sm:px-6 sm:py-24 lg:grid-cols-4">
        {MODULES.map((m, i) => (
          <div
            key={m.title}
            style={{ animationDelay: `${i * 60}ms` }}
            className={`card-duo animate-fade-in-up rounded-2xl p-6 text-ink shadow-sm ${m.color}`}
          >
            <h3 className="text-lg font-bold">{m.title}</h3>
            <p className="mt-2 text-sm text-ink/80">{m.description}</p>
          </div>
        ))}
      </section>

      {stats ? (
        <section className="border-t border-border bg-surface-card px-4 py-16 sm:px-6">
          <div className="mx-auto grid max-w-6xl grid-cols-2 gap-8 text-center sm:grid-cols-4">
            <Stat value={stats.totalActiveContributors} label="Active Contributors" />
            <Stat value={stats.totalContributions} label="Contributions" />
            <Stat value={stats.activeLanguages} label="Languages" />
            <Stat value={stats.audioHours} label="Hours of Audio" />
          </div>
        </section>
      ) : null}

      <Footer />
    </div>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="text-4xl font-extrabold text-brand">{value.toLocaleString()}</div>
      <div className="mt-1 text-sm text-ink-muted">{label}</div>
    </div>
  );
}
