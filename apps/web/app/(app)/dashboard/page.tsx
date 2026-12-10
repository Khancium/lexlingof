"use client";

import { useEffect, useState } from "react";
import type { ComponentType } from "react";
import Link from "next/link";
import { useAuthStore } from "@/lib/store";
import { api, getErrorMessage, type StreakStatus, type UserStatsResponse } from "@/lib/api";
import { LEVEL_COLOR, NEXT_LEVEL, useLevelThresholds } from "@/lib/level";
import { SuggestionBox } from "@/components/suggestion-box";
import { MicIcon, SceneIcon, TranslateIcon, UploadCloudIcon } from "@/components/contribute-icons";

const QUICK_ACTIONS: {
  href: string;
  title: string;
  icon: ComponentType<{ className?: string }>;
  color: string;
  description: string;
  detail: string;
}[] = [
  {
    href: "/contribute/concept",
    title: "Record a Word",
    icon: MicIcon,
    color: "bg-brand",
    description: "Pick an everyday object from a category and say its name in your language.",
    detail: "Up to 3 different words per object, up to 10 seconds each. Add spelling and pronunciation if you know them.",
  },
  {
    href: "/contribute/audio",
    title: "Upload Audio",
    icon: UploadCloudIcon,
    color: "bg-accent",
    description: "Share a recording you already have — a conversation, a story, a song.",
    detail: "Any length. You can add a written transcription and an English translation for extra points.",
  },
  {
    href: "/contribute/translate",
    title: "Translate",
    icon: TranslateIcon,
    color: "bg-secondary",
    description: "Read a sentence in English, Urdu or Persian and say it aloud in your language.",
    detail: "Sentences are grouped by topic (greetings, work, agriculture...) and worked through in order, so you can track your progress. Up to 60 seconds each.",
  },
  {
    href: "/contribute/scene",
    title: "Describe a Scene",
    icon: SceneIcon,
    color: "bg-gem",
    description: "Look at a picture and describe out loud what is happening in it.",
    detail: "Speak as long as you like — longer, richer descriptions earn more points.",
  },
];

export default function DashboardPage() {
  const user = useAuthStore((state) => state.user);
  const [stats, setStats] = useState<UserStatsResponse["stats"]>(null);
  const [streak, setStreak] = useState(0);
  const [streakStatus, setStreakStatus] = useState<StreakStatus>("active");
  const [statsError, setStatsError] = useState<string | null>(null);

  useEffect(() => {
    api.users
      .getStats()
      .then((res) => {
        setStats(res.stats);
        setStreak(res.streak?.currentStreak ?? 0);
        setStreakStatus(res.streak?.status ?? "active");
      })
      .catch((err) => setStatsError(getErrorMessage(err, "Failed to load your stats")));
  }, []);

  const levelThresholds = useLevelThresholds();
  const level = stats?.level ?? user?.level ?? "BRONZE";
  const totalContributions = stats?.totalContributions ?? user?.totalContributions ?? 0;
  const nextLevel = NEXT_LEVEL[level];
  const nextThreshold = nextLevel ? levelThresholds[nextLevel] : null;
  const progressPct = nextThreshold ? Math.min(100, Math.round((totalContributions / nextThreshold) * 100)) : 100;

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold text-ink">Welcome back, {user?.displayName}</h1>

      {statsError ? <p className="text-sm text-red-600">{statsError}</p> : null}

      <div className={`card-duo rounded-2xl p-6 text-white shadow-sm ${LEVEL_COLOR[level]}`}>
        <div className="flex items-center justify-between">
          <div>
            <div className="text-2xl font-extrabold">{level}</div>
            <div className="text-sm opacity-90">{totalContributions} contributions</div>
          </div>
          {nextThreshold ? (
            <div className="text-right text-sm font-semibold opacity-90">
              {totalContributions} / {nextThreshold} for {nextLevel}
            </div>
          ) : (
            <div className="text-sm font-semibold opacity-90">Highest level reached</div>
          )}
        </div>
        {nextThreshold ? (
          <div className="progress-duo-track mt-4 bg-black/20">
            <div className="progress-duo-fill bg-white" style={{ width: `${progressPct}%` }} />
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard label="Total Contributions" value={stats?.totalContributions ?? 0} />
        <StatCard label="Points" value={stats?.totalPoints ?? user?.totalPoints ?? 0} emoji="⚡" />
        <StatCard
          label="Streak"
          value={streak}
          emoji="🔥"
          hint={streakStatus === "grace" ? "Contribute today to keep it!" : streakStatus === "broken" ? "Start a new streak today" : null}
        />
      </div>

      <div>
        <h2 className="mb-4 text-xl font-bold text-ink">Contribute</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {QUICK_ACTIONS.map((action, i) => (
            <Link
              key={action.href}
              href={action.href}
              style={{ animationDelay: `${i * 60}ms` }}
              className={`card-duo animate-fade-in-up flex flex-col gap-1 rounded-2xl p-6 text-ink shadow-sm transition hover:brightness-105 ${action.color}`}
            >
              <span className="flex items-center gap-2 font-semibold">
                <action.icon className="h-6 w-6 shrink-0" />
                {action.title}
              </span>
              <span className="text-sm text-ink/80">{action.description}</span>
              <span className="text-xs text-ink/70">{action.detail}</span>
            </Link>
          ))}
        </div>
      </div>

      <SuggestionBox />
    </div>
  );
}

function StatCard({ label, value, emoji, hint }: { label: string; value: number; emoji?: string; hint?: string | null }) {
  return (
    <div className="card-duo rounded-2xl bg-surface-card p-5 text-center shadow-sm">
      <div className="animate-duo-pop text-2xl font-bold text-ink">
        {emoji ? `${emoji} ` : ""}
        {value}
      </div>
      <div className="mt-1 text-xs text-ink-muted">{label}</div>
      {hint ? <div className="mt-1 text-[11px] font-semibold text-amber-600">{hint}</div> : null}
    </div>
  );
}
