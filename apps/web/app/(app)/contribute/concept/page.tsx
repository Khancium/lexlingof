"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  api,
  getErrorMessage,
  type Category,
  type ConceptDetail,
  type ConceptListItem,
  type RecordedSynonyms,
} from "@/lib/api";
import { useContributorLanguage } from "@/lib/useContributorLanguage";
import { tileAccentBg } from "@/lib/tile-accent";
import { useAuthStore } from "@/lib/store";
import { seededShuffle } from "@/lib/shuffle";
import { readUrlParam, useUrlStateSync } from "@/lib/url-state";
import { Pagination } from "@/components/admin-pagination";
import AudioRecorder from "@/components/audio-recorder";
import { SuggestBetterImageButton } from "@/components/suggest-better-image-button";
import { ImageCarousel } from "@/components/image-carousel";

type Recording = { file: File; durationMs: number; checksum: string };
type Step = "categories" | "concepts" | "record";
// Just enough to identify the open category and render its heading -- the
// full Category object (icon/counts) only exists for the tiles step, and a
// reload restores this from the URL alone, with no counts to show anyway.
type ActiveCategory = { id: string; name: string } | null;

const LIST_PAGE_SIZE = 50;

export default function ConceptPage() {
  return (
    <Suspense fallback={<p className="text-ink-muted">Loading...</p>}>
      <ConceptPageInner />
    </Suspense>
  );
}

function ConceptPageInner() {
  // Arriving from a failed-submission "Submit Again" link
  // (?conceptId=X&synonymIndex=N) -- jumps straight into recording that
  // exact object/synonym instead of making the user re-find it by hand.
  const searchParams = useSearchParams();
  const deepLinkConceptId = searchParams.get("conceptId");
  const deepLinkSynonymIndex = searchParams.get("synonymIndex");

  const { languageId, dialectId, isLoading: languageLoading } = useContributorLanguage();
  const userId = useAuthStore((state) => state.user?.id);
  const autoLoadNext = useAuthStore((state) => state.user?.autoLoadNext ?? true);

  const [step, setStep] = useState<Step>(() => (readUrlParam("view", "categories") === "list" ? "concepts" : "categories"));

  const [categories, setCategories] = useState<Category[]>([]);
  const [categorySearch, setCategorySearch] = useState("");
  const [category, setCategory] = useState<ActiveCategory>(() => {
    const id = readUrlParam("categoryId", "");
    return id ? { id, name: readUrlParam("categoryName", "") } : null;
  });
  const [lastVisitedCategory, setLastVisitedCategory] = useState<Category | null>(null);

  const [concepts, setConcepts] = useState<ConceptListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(() => readUrlParam("offset", 0));
  const [limit, setLimit] = useState(() => readUrlParam("limit", LIST_PAGE_SIZE));
  const [loadingConcepts, setLoadingConcepts] = useState(false);
  const [conceptSearch, setConceptSearch] = useState(() => readUrlParam("search", ""));
  const [debouncedConceptSearch, setDebouncedConceptSearch] = useState(() => readUrlParam("search", ""));

  const [concept, setConcept] = useState<ConceptDetail | null>(null);
  const [recordedSynonyms, setRecordedSynonyms] = useState<RecordedSynonyms | null>(null);
  const [loadingConcept, setLoadingConcept] = useState(false);
  const [conceptError, setConceptError] = useState<string | null>(null);

  const [synonymIndex, setSynonymIndex] = useState<1 | 2 | 3>(1);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [nativeWord, setNativeWord] = useState("");
  const [romanization, setRomanization] = useState("");
  const [ipa, setIpa] = useState("");
  const [recording, setRecording] = useState<Recording | null>(null);
  // Tracks which recording (by object identity) was last successfully
  // submitted, so Submit re-locks after a click instead of staying clickable
  // -- it only unlocks again once `recording` actually changes (a retake, or
  // switching to a different synonym resets both to null).
  const [lastSubmittedRecording, setLastSubmittedRecording] = useState<Recording | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Separate from lastSubmittedRecording (which only locks the button) --
  // for a synonym that was ALREADY recorded, the "✓ recorded" checkmark and
  // "Already recorded" note are both showing before the retake even starts,
  // so a successful override looks visually identical to doing nothing
  // without an explicit confirmation here.
  const [justSubmitted, setJustSubmitted] = useState(false);

  useEffect(() => {
    api.categories.getAll().then((all) => {
      // A category an admin has emptied out (deleted every concept in it)
      // has nothing left to record here -- hide the tile rather than
      // showing a dead end with "0 / 0 objects". Categories still exist for
      // admin management purposes (adding new concepts into them later);
      // this filter is purely a display concern for the contributor-facing
      // page, not something the backend or the admin categories list applies.
      const nonEmpty = all.filter((c) => c.conceptCount > 0);
      setCategories(userId ? seededShuffle(nonEmpty, userId) : nonEmpty);
    });
  }, [userId]);

  // Guards against a slow, now-stale search response overwriting a faster,
  // more recent one -- without this, typing quickly could briefly show
  // results for an earlier keystroke if its request happened to resolve
  // after the latest one's.
  const conceptsRequestId = useRef(0);
  // conceptSearch and debouncedConceptSearch start equal (both read from the
  // URL on mount) -- skip this effect's first run so it doesn't reset a
  // just-restored offset back to 0 before anything's actually changed.
  const isFirstSearchRun = useRef(true);

  // Keeps the URL in sync with the open category/search/page, so a reload
  // (or a shared link) lands back on the same spot instead of resetting to
  // the category tiles -- only meaningful once a category is open.
  useUrlStateSync({
    view: step === "concepts" ? "list" : undefined,
    categoryId: step === "concepts" ? (category?.id ?? undefined) : undefined,
    categoryName: step === "concepts" ? (category?.name ?? undefined) : undefined,
    search: step === "concepts" ? debouncedConceptSearch : undefined,
    offset: step === "concepts" ? offset : undefined,
    limit: step === "concepts" ? limit : undefined,
  });

  function loadConcepts() {
    if (!category) return;
    const requestId = ++conceptsRequestId.current;
    setLoadingConcepts(true);
    api.concepts
      .getAll({ categoryId: category.id, search: debouncedConceptSearch.trim() || undefined, limit, offset })
      .then((res) => {
        if (requestId !== conceptsRequestId.current) return;
        setConcepts(res.items);
        setTotal(res.total);
      })
      .finally(() => {
        if (requestId === conceptsRequestId.current) setLoadingConcepts(false);
      });
  }

  function openCategory(c: Category) {
    setCategory({ id: c.id, name: c.nameEnglish });
    setLastVisitedCategory(c);
    setStep("concepts");
    setConceptSearch("");
    setDebouncedConceptSearch("");
    setOffset(0);
  }

  useEffect(() => {
    if (step !== "concepts" || !category) return;
    loadConcepts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, category, limit, offset, debouncedConceptSearch]);

  // Re-query as the user types, rather than filtering the already-fetched
  // page client-side, since a search can match concepts outside the current page.
  useEffect(() => {
    if (isFirstSearchRun.current) {
      isFirstSearchRun.current = false;
      return;
    }
    const timeout = setTimeout(() => {
      setDebouncedConceptSearch(conceptSearch);
      setOffset(0);
    }, 250);
    return () => clearTimeout(timeout);
  }, [conceptSearch]);

  const openConcept = useCallback(async (item: ConceptListItem) => {
    setStep("record");
    setLoadingConcept(true);
    setConceptError(null);
    setNativeWord("");
    setRomanization("");
    setIpa("");
    setRecording(null);
    setLastSubmittedRecording(null);
    setSynonymIndex(1);
    setDetailsOpen(false);
    setSubmitError(null);
    try {
      const [detail, recorded] = await Promise.all([
        api.concepts.getById(item.id),
        api.contributions.getWordLimits(item.id),
      ]);
      setConcept(detail);
      setRecordedSynonyms(recorded);
    } catch (err) {
      setConcept(null);
      setConceptError(getErrorMessage(err, "Failed to load object"));
    } finally {
      setLoadingConcept(false);
    }
  }, []);

  useEffect(() => {
    if (!deepLinkConceptId) return;
    openConcept({ id: deepLinkConceptId } as ConceptListItem).then(() => {
      const idx = Number(deepLinkSynonymIndex);
      if (idx === 1 || idx === 2 || idx === 3) setSynonymIndex(idx);
    });
    // Only ever run once, for the initial deep link -- openConcept itself
    // resets synonymIndex to 1, which is why the override happens after it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkConceptId]);

  const filteredCategories = categorySearch.trim()
    ? categories.filter((c) => c.nameEnglish.toLowerCase().includes(categorySearch.trim().toLowerCase()))
    : categories;

  const conceptIndex = concept ? concepts.findIndex((c) => c.id === concept.id) : -1;

  function goToAdjacentConcept(direction: 1 | -1) {
    if (conceptIndex === -1) return;
    const nextItem = concepts[conceptIndex + direction];
    if (nextItem) openConcept(nextItem);
  }

  function selectSynonym(idx: 1 | 2 | 3) {
    if (idx === synonymIndex) return;
    setSynonymIndex(idx);
    setRecording(null);
    setLastSubmittedRecording(null);
    setNativeWord("");
    setRomanization("");
    setIpa("");
    setDetailsOpen(false);
    setSubmitError(null);
    setJustSubmitted(false);
  }

  async function handleSubmit() {
    if (!concept || !languageId || !recording) return;
    setIsSubmitting(true);
    setSubmitError(null);
    setJustSubmitted(false);
    try {
      // A single request hands the audio + fields to the backend's buffer,
      // which acks immediately and finishes the R2 upload + DB write in the
      // background -- no waiting on either network hop here. There's no take
      // limit -- recording this synonym again overrides whatever's already
      // stored for it, in the database and in object storage.
      await api.buffer.submitWord(
        {
          conceptId: concept.id,
          languageId,
          dialectId: dialectId ?? undefined,
          nativeWord: nativeWord.trim() || undefined,
          romanization: romanization.trim() || undefined,
          ipa: ipa.trim() || undefined,
          synonymIndex,
          durationMs: Math.round(recording.durationMs),
        },
        recording.file,
      );

      setLastSubmittedRecording(recording);
      setRecordedSynonyms((prev) => (prev ? { ...prev, [synonymIndex]: true } : prev));
      setJustSubmitted(true);
      // Same auto-advance the translate module already does on submit --
      // Previous/Next stay fully functional, this just saves the extra
      // click to move on when there's a next object in the current list.
      // Gated by the user's Settings preference, same as translate/scene.
      if (autoLoadNext) goToAdjacentConcept(1);
    } catch (err) {
      setSubmitError(getErrorMessage(err, "Failed to submit recording"));
    } finally {
      setIsSubmitting(false);
    }
  }

  const canSubmit = !!recording && recording !== lastSubmittedRecording && !!languageId && !isSubmitting;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        {step === "categories" ? (
          <Link
            href="/contribute"
            className="btn-duo btn-duo-secondary shrink-0 bg-surface-card px-3 py-1.5 text-xs font-medium text-ink hover:bg-border"
          >
            <span className="sm:hidden">← Back</span>
            <span className="hidden sm:inline">← Back to Contribute</span>
          </Link>
        ) : (
          <button
            onClick={() => (step === "record" ? setStep("concepts") : setStep("categories"))}
            className="btn-duo btn-duo-secondary shrink-0 bg-surface-card px-3 py-1.5 text-xs font-medium text-ink hover:bg-border"
          >
            ← Back
          </button>
        )}
        {step !== "record" ? (
          <h1 className="sm:min-w-0 sm:flex-1 sm:truncate text-2xl font-bold text-ink">
            {step === "categories" ? "Record a Word" : category ? category.name : "Record a Word"}
          </h1>
        ) : null}
      </div>

      {step === "categories" && (
        <>
          <p className="text-sm font-semibold text-ink-muted">
            {lastVisitedCategory ? `Recently visited: ${lastVisitedCategory.nameEnglish}` : "Categories"}
          </p>
          <input
            value={categorySearch}
            onChange={(e) => setCategorySearch(e.target.value)}
            placeholder="Search categories..."
            className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
          />
          {filteredCategories.length === 0 ? (
            <p className="text-ink-muted">No categories found.</p>
          ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {filteredCategories.map((c, i) => {
              const pct = c.conceptCount > 0 ? Math.min(100, Math.round((c.contributedCount / c.conceptCount) * 100)) : 0;
              const accent = tileAccentBg(i);
              return (
                <button
                  key={c.id}
                  onClick={() => openCategory(c)}
                  className="card-duo flex flex-col items-center gap-2 rounded-2xl bg-surface p-6 text-center shadow-sm transition hover:shadow-md"
                >
                  <span className={`flex h-14 w-14 items-center justify-center rounded-full text-3xl text-ink-inverted ${accent}`}>
                    {c.icon ?? "📦"}
                  </span>
                  <span className="font-semibold text-ink">{c.nameEnglish}</span>
                  <span className="text-xs text-ink-muted">
                    {c.contributedCount} / {c.conceptCount} objects
                  </span>
                  <div className="progress-duo-track h-1.5 w-full">
                    <div className={`progress-duo-fill ${accent}`} style={{ width: `${pct}%` }} />
                  </div>
                </button>
              );
            })}
          </div>
          )}
        </>
      )}

      {step === "concepts" && (
        <>
          <input
            value={conceptSearch}
            onChange={(e) => setConceptSearch(e.target.value)}
            placeholder="Search objects..."
            className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
          />
          {loadingConcepts ? (
            <p className="text-ink-muted">Loading...</p>
          ) : concepts.length === 0 ? (
            <p className="text-ink-muted">No objects found.</p>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              {concepts.map((item) => (
                <button
                  key={item.id}
                  onClick={() => openConcept(item)}
                  className={`card-duo flex flex-col items-center overflow-hidden rounded-2xl text-center shadow-sm transition hover:shadow-md ${
                    item.hasContributed ? "bg-brand-light/40" : "bg-surface"
                  }`}
                >
                  {item.imageUrl ? (
                    <Image src={item.imageUrl} alt="" width={320} height={180} className="aspect-video w-full object-cover" />
                  ) : item.showLabelWhenNoImage ? (
                    <div className="flex aspect-video w-full items-center justify-center bg-[#4b3621] px-3 text-center">
                      <span className="font-semibold text-[#d4af37]">{item.labelEnglish}</span>
                    </div>
                  ) : (
                    <span className="flex aspect-video w-full items-center justify-center text-3xl">🖼️</span>
                  )}
                  <div className="space-y-1 px-4 py-3">
                    <span className="font-semibold text-ink">{item.labelEnglish}</span>
                    {item.hasContributed ? <span className="block text-xs text-brand-dark">✓ Contributed</span> : null}
                  </div>
                </button>
              ))}
            </div>
          )}
          <Pagination
            offset={offset}
            limit={limit}
            total={total}
            onChange={setOffset}
            onLimitChange={(n) => {
              setLimit(n);
              setOffset(0);
            }}
            showPageNumbers
          />
        </>
      )}

      {step === "record" && (
        <>
          {loadingConcept ? (
            <p className="text-ink-muted">Loading...</p>
          ) : conceptError || !concept ? (
            <p className="text-red-600">{conceptError ?? "Failed to load object"}</p>
          ) : (
            <div className="space-y-2">
              {/* Negative margin cancels the page shell's own px-4/sm:px-6 so
                 this reaches the true viewport edge on a phone -- the shell
                 padding is still in effect for every other block on the
                 page, just not this one. */}
              <div className="-mx-4 sm:-mx-6">
                {concept.media.length === 0 && concept.showLabelWhenNoImage ? (
                  <div className="flex aspect-video w-full items-center justify-center bg-[#4b3621] px-4 text-center sm:rounded-2xl">
                    <span className="text-2xl font-semibold text-[#d4af37]">{concept.labelEnglish}</span>
                  </div>
                ) : (
                  <ImageCarousel images={concept.media} alt={concept.labelEnglish} />
                )}
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => goToAdjacentConcept(-1)}
                  disabled={conceptIndex <= 0}
                  className="btn-duo btn-duo-secondary flex-1 bg-surface-card py-2 text-sm font-semibold text-ink transition hover:bg-border disabled:opacity-50"
                >
                  ← Previous
                </button>
                <button
                  onClick={() => goToAdjacentConcept(1)}
                  disabled={conceptIndex === -1 || conceptIndex >= concepts.length - 1}
                  className="btn-duo btn-duo-secondary flex-1 bg-surface-card py-2 text-sm font-semibold text-ink transition hover:bg-border disabled:opacity-50"
                >
                  Next →
                </button>
              </div>

              <div className="text-center">
                <div className="text-xl font-bold text-ink">{concept.labelEnglish}</div>
                <div className="text-xs text-ink-muted">{concept.category.name}</div>
                <div className="mt-0.5 flex justify-center gap-3">
                  <SuggestBetterImageButton itemLabel={concept.labelEnglish} conceptId={concept.id} />
                  <Link href={`/forum?conceptId=${concept.id}`} className="text-xs font-semibold text-brand hover:underline">
                    💬 Share to Forum
                  </Link>
                </div>
              </div>

              <div className="flex items-center justify-center gap-3">
                <span className="text-sm font-medium text-ink-muted">Synonym:</span>
                {([1, 2, 3] as const).map((idx) => {
                  const recorded = recordedSynonyms?.[idx] ?? false;
                  return (
                    <button
                      key={idx}
                      onClick={() => selectSynonym(idx)}
                      className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold transition ${
                        synonymIndex === idx
                          ? "bg-brand text-ink-inverted"
                          : recorded
                            ? "bg-brand-light text-brand-dark hover:bg-border"
                            : "bg-surface-card text-ink-muted hover:bg-border"
                      }`}
                    >
                      {recorded && synonymIndex !== idx ? "✓" : idx}
                    </button>
                  );
                })}
              </div>
              {recordedSynonyms?.[synonymIndex] ? (
                <p className="text-center text-xs text-ink-muted">
                  Already recorded -- record again to replace it.
                </p>
              ) : null}

              <div className="card-duo flex flex-col items-center justify-center gap-2 rounded-2xl bg-surface py-3 shadow-sm">
                <AudioRecorder
                  key={synonymIndex}
                  maxDurationMs={10000}
                  onRecordingComplete={(file, durationMs, checksum) => {
                    setRecording({ file, durationMs, checksum });
                    setJustSubmitted(false);
                  }}
                  onError={(message) => setSubmitError(message)}
                  onSubmit={handleSubmit}
                  submitDisabled={!canSubmit}
                  isSubmitting={isSubmitting}
                />
              </div>

              <div className="overflow-hidden rounded-2xl bg-surface shadow-sm">
                <button
                  type="button"
                  onClick={() => setDetailsOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-2 text-left text-sm"
                >
                  <span className="font-medium text-ink">Add word details (optional)</span>
                  <span className={`text-ink-muted transition-transform ${detailsOpen ? "rotate-180" : ""}`}>▾</span>
                </button>
                {detailsOpen && (
                  <div className="space-y-2 px-4 pb-4">
                    <input
                      value={nativeWord}
                      onChange={(e) => setNativeWord(e.target.value)}
                      placeholder="Your word"
                      className="w-full rounded-lg bg-surface-card px-4 py-2 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
                    />
                    <input
                      value={romanization}
                      onChange={(e) => setRomanization(e.target.value)}
                      placeholder="Romanization"
                      className="w-full rounded-lg bg-surface-card px-4 py-2 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
                    />
                    <input
                      value={ipa}
                      onChange={(e) => setIpa(e.target.value)}
                      placeholder="IPA"
                      className="w-full rounded-lg bg-surface-card px-4 py-2 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
                    />
                  </div>
                )}
              </div>

              {!languageId && !languageLoading ? (
                <p className="text-center text-sm text-red-600">
                  Your language isn&apos;t set yet.{" "}
                  <Link href="/onboarding" className="font-semibold underline">
                    Complete your profile
                  </Link>{" "}
                  before contributing.
                </p>
              ) : null}
              {submitError ? <p className="text-center text-sm text-red-600">{submitError}</p> : null}
              {justSubmitted && !submitError ? (
                <p className="text-center text-sm font-semibold text-emerald-600">✓ Recording saved</p>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}
