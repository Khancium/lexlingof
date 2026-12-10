import Link from "next/link";
import type { ComponentType } from "react";
import { MicIcon, SceneIcon, TranslateIcon, UploadCloudIcon } from "@/components/contribute-icons";

const CARDS: { href: string; color: string; icon: ComponentType<{ className?: string }>; title: string; description: string }[] = [
  {
    href: "/contribute/concept",
    color: "bg-brand",
    icon: MicIcon,
    title: "Record Words",
    description: "Record individual words in your language",
  },
  {
    href: "/contribute/audio",
    color: "bg-accent",
    icon: UploadCloudIcon,
    title: "Upload Audio",
    description: "Share existing recordings of conversations and stories",
  },
  {
    href: "/contribute/translate",
    color: "bg-secondary",
    icon: TranslateIcon,
    title: "Translate Sentences",
    description: "Translate and record sentences, topic by topic",
  },
  {
    href: "/contribute/scene",
    color: "bg-gem",
    icon: SceneIcon,
    title: "Describe a Scene",
    description: "Describe what you see in an image",
  },
];

export default function ContributePage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-ink">Contribute</h1>

      <div className="space-y-4">
        {CARDS.map((card, i) => (
          <Link
            key={card.href}
            href={card.href}
            style={{ animationDelay: `${i * 60}ms` }}
            className={`card-duo animate-fade-in-up flex items-center gap-4 rounded-2xl p-5 text-ink shadow-sm transition hover:brightness-105 ${card.color}`}
          >
            <card.icon className="h-8 w-8 shrink-0 text-ink" />
            <div className="flex-1">
              <div className="font-bold">{card.title}</div>
              <div className="mt-0.5 text-sm text-ink/80">{card.description}</div>
            </div>
            <span className="text-xl text-ink/70">›</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
