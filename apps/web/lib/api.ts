import axios, { type AxiosError, type InternalAxiosRequestConfig } from "axios";

// The refresh token itself lives in an httpOnly cookie the backend sets
// (auth.routes.ts) -- this JS can't read it and never tries to. This flag is
// NOT a secret, just a plain marker ("a login happened in this browser, a
// session cookie might still be valid") so loadUser() can skip firing GET
// /users/me on every page load when there's plainly nothing to restore --
// the same optimization the old sessionStorage-token read gave for free,
// now done with a value that leaks nothing if read by an injected script.
const SESSION_HINT_KEY = "lexlingo_has_session";

// In-memory only -- never persisted, so it's gone on a full page reload (the
// refresh cookie is what re-establishes a session on the next boot).
let accessToken: string | null = null;

type ZodIssueLike = { path?: (string | number)[]; message?: string };

export function getErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { message?: string; issues?: ZodIssueLike[] } | undefined;
    // The backend's ZodError handler returns a flat "Validation failed"
    // message with the field-level detail in `issues` -- surface the first
    // issue instead, or the generic message is useless for diagnosing which
    // field actually failed.
    if (data?.issues?.length) {
      const issue = data.issues[0];
      const field = issue.path?.length ? `${issue.path.join(".")}: ` : "";
      return `${field}${issue.message ?? data.message ?? fallback}`;
    }
    if (data?.message) return data.message;
  }
  return err instanceof Error ? err.message : fallback;
}

function setAccessToken(token: string | null): void {
  accessToken = token;
}

// Lets loadUser() skip GET /users/me entirely when there's plainly no
// session to restore, instead of firing it unconditionally on every app
// boot and letting it 401 for every anonymous visitor (harmless -- caught
// and treated as "not logged in" -- but a needless round trip, and shows up
// as a red 401 in the browser's network tab on the login/register pages).
// This is a plain presence flag, not the token itself -- see the
// SESSION_HINT_KEY comment above.
export function hasStoredRefreshToken(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(SESSION_HINT_KEY) !== null;
}

function setSessionHint(present: boolean): void {
  if (typeof window === "undefined") return;
  if (present) {
    window.localStorage.setItem(SESSION_HINT_KEY, "1");
  } else {
    window.localStorage.removeItem(SESSION_HINT_KEY);
  }
}

/** Drops the "a session might exist" hint -- for when a restore attempt definitively failed, so later boots stop re-firing a refresh that can only 401. */
export function clearSessionHint(): void {
  setSessionHint(false);
}

// Only redirects when a session actually existed and its refresh failed
// (e.g. an expired/revoked refresh token) -- NOT when there was simply never
// a session to begin with (loadUser() skips calling getMe() at all in that
// case, but any other authenticated call made with no session would
// otherwise 401 into here too) -- without this distinction, that case would
// force-redirect to /login for someone who was never logged in to begin with.
function clearSessionAndRedirectToLogin(hadSession: boolean): void {
  setAccessToken(null);
  setSessionHint(false);
  if (hadSession && typeof window !== "undefined") {
    window.location.href = "/login";
  }
}

const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001",
  timeout: 30000,
  // Required for the browser to send the httpOnly refresh-token cookie
  // (auth.routes.ts) on cross-origin requests to the API.
  withCredentials: true,
});

apiClient.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

type RetryableConfig = InternalAxiosRequestConfig & { _retry?: boolean };

// Concurrent 401s share one refresh call instead of each firing their own.
let refreshPromise: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (!hasStoredRefreshToken()) {
    return null;
  }

  // Not apiClient -- a plain axios call still needs withCredentials set
  // explicitly, since that option isn't inherited from apiClient's defaults.
  const response = await axios.post<TokenPair>(`${apiClient.defaults.baseURL}/api/v1/auth/refresh`, {}, { withCredentials: true });
  const { accessToken: newAccessToken } = response.data;

  setAccessToken(newAccessToken);

  return newAccessToken;
}

/**
 * Mints an access token before the first authenticated request of a page load,
 * sharing the same in-flight promise as the 401-retry path.
 *
 * The access token is memory-only, so after a reload there is never one. Left
 * to the interceptor, boot cost three sequential round trips -- GET /users/me,
 * which 401s, then the refresh, then /users/me again -- and at cross-region
 * latency that is most of the time the app spends on its blocking spinner. It
 * is also where the spurious 401 in the browser console on sign-in came from.
 */
export async function ensureAccessToken(): Promise<string | null> {
  if (accessToken) return accessToken;
  if (!hasStoredRefreshToken()) return null;
  if (!refreshPromise) {
    refreshPromise = refreshAccessToken().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as RetryableConfig | undefined;
    const isAuthEndpoint = originalRequest?.url?.includes("/api/v1/auth/");

    if (
      error.response?.status !== 401 ||
      !originalRequest ||
      originalRequest._retry ||
      isAuthEndpoint
    ) {
      return Promise.reject(error);
    }
    originalRequest._retry = true;
    const hadSession = hasStoredRefreshToken();

    try {
      if (!refreshPromise) {
        refreshPromise = refreshAccessToken().finally(() => {
          refreshPromise = null;
        });
      }
      const newAccessToken = await refreshPromise;

      if (!newAccessToken) {
        throw new Error("No refresh token available");
      }

      originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
      return apiClient(originalRequest);
    } catch (refreshError) {
      clearSessionAndRedirectToLogin(hadSession);
      return Promise.reject(refreshError);
    }
  },
);

/* -------------------------------------------------------------------------- */
/*                                    Types                                   */
/* -------------------------------------------------------------------------- */

export type ContributorLevel = "BRONZE" | "SILVER" | "GOLD" | "PLATINUM";
export type ModuleType = "WORD" | "TRANSCRIPTION" | "TRANSLATION" | "SCENE";
export type SceneDifficulty = "easy" | "medium" | "hard" | "expert";
export type ReviewDecision = "valid" | "needs_correction" | "invalid" | "cannot_decide";

// The refresh token never appears in a response body -- it's set directly as
// an httpOnly cookie by the backend (auth.routes.ts).
type TokenPair = { accessToken: string };

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  role: string;
};

export type AuthResponse = TokenPair & { user: AuthUser };

export type TermsResponse = { version: string; content: string; acknowledgementItems?: string[] };

export type NotificationItem = {
  id: string;
  channel: "in_app" | "email" | "push";
  status: "pending" | "sent" | "delivered" | "failed" | "read";
  notificationType: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  readAt: string | null;
  sentAt: string | null;
  createdAt: string;
};

export type UserProfile = {
  id: string;
  email: string;
  displayName: string;
  role: string;
  createdAt: string;
  avatarUrl: string | null;
  level: ContributorLevel;
  totalPoints: number;
  verifiedContributions: number;
  totalContributions: number;
  currentStreak: number;
  longestStreak: number;
  streakStatus: StreakStatus;
  language: { id: string; code: string; nameEnglish: string; nameNative: string } | null;
  dialect: { id: string; code: string; nameEnglish: string } | null;
  location: { country: string | null; city: string | null; village: string | null; showLocation: boolean } | null;
  biography: string | null;
  pointsThisWeek: number;
  lastContributionAt: string | null;
  autoLoadNext: boolean;
  pushNotificationsEnabled: boolean;
};

export type UpdateMeInput = Partial<{
  displayName: string;
  biography: string;
  timezone: string;
  locale: string;
  primaryLanguageId: string;
  primaryDialectId: string;
  locationCountry: string;
  locationCity: string;
  locationVillage: string;
  tribe: string;
  showLocation: boolean;
  autoLoadNext: boolean;
  pushNotificationsEnabled: boolean;
}>;

export type NamedOption = { id: string; name: string };

export type GenderOption = "male" | "female" | "other" | "prefer_not_to_say";

export type EducationLevel = "none" | "high_school" | "bachelors" | "masters" | "phd";

export type ContributorDemographics = {
  fullName: string;
  age: number;
  dateOfBirth: string | null;
  gender: GenderOption;
  motherTongue: string;
  country: string;
  city: string;
  dialect: string | null;
  educationLevel: EducationLevel | null;
  profession: string | null;
  tribeName: string | null;
  subTribeName: string | null;
  villageName: string | null;
  quarterName: string | null;
};

export type SubmitDemographicsInput = {
  fullName: string;
  dateOfBirth: string;
  gender: GenderOption;
  motherTongue: string;
  tribe: string;
  subTribes?: string[];
  country: string;
  city: string;
  village: string;
  quarter?: string;
  dialect?: string;
  educationLevel?: EducationLevel;
  profession?: string;
};

export type FillOptionalDemographicsInput = {
  subTribes?: string[];
  quarter?: string;
  dialect?: string;
  educationLevel?: EducationLevel;
  profession?: string;
};

export type UserStatsResponse = {
  stats: {
    totalContributions: number;
    verifiedContributions: number;
    totalPoints: number;
    wordContributions: number;
    audioContributions: number;
    translationContributions: number;
    sceneContributionsCount: number;
    level: ContributorLevel;
  } | null;
  streak: { currentStreak: number; longestStreak: number; status: StreakStatus } | null;
};

/** "grace" = last contribution was yesterday -- still alive, but breaks if today passes with no activity. */
export type StreakStatus = "active" | "grace" | "broken";

export type ContributionsQuery = { limit?: number; offset?: number; moduleType?: ModuleType };
export type ContributionDetail = {
  nativeWord?: string | null;
  romanization?: string | null;
  durationMs?: number | null;
  title?: string | null;
  recordingType?: string | null;
  nativeText?: string | null;
  sceneId?: string | null;
  sceneTitle?: string | null;
  audioFileId?: string | null;
  imageUrl?: string | null;
};
export type ContributionListItem = {
  id: string;
  moduleType: ModuleType;
  status: string;
  totalPoints: number | null;
  submittedAt: string;
  verifiedAt: string | null;
  detail: ContributionDetail | null;
};
export type ContributionsResponse = { items: ContributionListItem[]; limit: number; offset: number; total: number };

export type Dialect = { id: string; code: string; nameEnglish: string; nameNative: string | null };
export type Language = {
  id: string;
  code: string;
  nameEnglish: string;
  nameNative: string;
  dialects: Dialect[];
};

export type Category = {
  id: string;
  slug: string;
  nameEnglish: string;
  icon: string | null;
  conceptCount: number;
  contributedCount: number;
};

export type ConceptsQuery = {
  categoryId?: string;
  search?: string;
  createdFrom?: string;
  createdTo?: string;
  hasImage?: "yes" | "no";
  /** Volunteer's "my own additions" filter -- true restricts the list to concepts this caller created. */
  mine?: boolean;
  /** Admin-only (silently ignored otherwise) -- includes hidden (isActive false, not deleted) concepts. */
  includeHidden?: boolean;
  limit?: number;
  offset?: number;
};
export type ConceptListItem = {
  id: string;
  categoryId: string;
  categoryName: string;
  slug: string;
  labelEnglish: string;
  description: string | null;
  createdAt: string;
  createdBy: string | null;
  isActive: boolean;
  showLabelWhenNoImage: boolean;
  imageUrl: string | null;
  imageMediaId: string | null;
  hasContributed: boolean;
};
export type ConceptsResponse = { items: ConceptListItem[]; limit: number; offset: number; total: number };
export type ConceptDetail = {
  id: string;
  slug: string;
  labelEnglish: string;
  description: string | null;
  showLabelWhenNoImage: boolean;
  category: { id: string; name: string; slug: string };
  media: { id: string; publicUrl: string; isPrimary: boolean }[];
};

export type NextConceptResponse = {
  concept: { id: string; slug: string; labelEnglish: string; description: string | null };
  category: { id: string; name: string; slug: string };
  publicUrl: string | null;
  recordedSynonyms: RecordedSynonyms;
};

export type PlayUrlResponse = { url: string; expiresAt: string };

export type SubmitWordInput = {
  audioFileId: string;
  conceptId: string;
  languageId: string;
  dialectId?: string;
  nativeWord?: string;
  romanization?: string;
  ipa?: string;
  synonymIndex: 1 | 2 | 3;
  durationMs: number;
  deviceId?: string;
  appVersion?: string;
  clientType?: string;
};
export type SubmitWordResponse = {
  contributionId: string;
  wordRecordingId: string;
  pointsAwarded: number;
  userLevel: ContributorLevel | null;
  currentStreak: number;
};

/** Which of the 3 synonym slots already have a recording -- there is no take limit, recording again just overrides it. */
export type RecordedSynonyms = Record<1 | 2 | 3, boolean>;

export type SubmitAudioInput = {
  audioFileId: string;
  languageId: string;
  dialectId?: string;
  title?: string;
  description?: string;
  recordingType: string;
  location?: string;
  recordedAt?: string;
  speakerDescription?: string;
  culturalContext?: string;
  source?: string;
  thirdPartyConsent?: boolean;
  deviceId?: string;
  appVersion?: string;
  clientType?: string;
};
export type SubmitAudioResponse = { contributionId: string; audioUploadId: string; pointsAwarded: number };

export type AddTranscriptionInput = { nativeText?: string; romanization?: string; ipa?: string; englishTranslation?: string };
export type AddTranscriptionResponse = { transcriptionId: string; version: number; pointsAwarded: number };

export type AddSegmentInput = {
  segmentIndex: number;
  startMs: number;
  endMs: number;
  nativeText?: string;
  romanization?: string;
  ipa?: string;
  speakerLabel?: string;
};
export type AddSegmentResponse = { segmentId: string; pointsAwarded: number };

/** A sentence is ONE meaning written in all three languages -- a recording of it applies to whichever one it was read in. */
export type SentenceLanguage = "english" | "urdu" | "persian";

export type SentenceCategoryRef = { id: string; name: string; slug: string };

export type SentenceItem = {
  id: string;
  englishText: string;
  urduText: string;
  persianText: string;
  /** Position within its category -- sentences are worked through in this order. */
  sortOrder: number;
  category: SentenceCategoryRef | null;
  hasTranslated: boolean;
};
export type SentencesResponse = { items: SentenceItem[]; limit: number; offset: number; total: number };

/** A category tile on the Translate page: how many sentences it has and how many of them this user already translated. */
export type SentenceCategoryTile = {
  id: string;
  slug: string;
  name: string;
  icon: string | null;
  sortOrder: number;
  sentenceCount: number;
  translatedCount: number;
};
export type SentenceCategoriesResponse = { items: SentenceCategoryTile[] };
export type CategorySentencesResponse = { category: SentenceCategoryRef; items: SentenceItem[]; total: number; limit: number; offset: number };

export type WordBufferMeta = {
  conceptId: string;
  languageId: string;
  dialectId?: string;
  nativeWord?: string;
  romanization?: string;
  ipa?: string;
  synonymIndex: number;
  durationMs: number;
};

export type TranslationBufferMeta = {
  sentenceId: string;
  languageId: string;
  dialectId?: string;
  nativeText?: string;
  romanization?: string;
  ipa?: string;
  durationMs: number;
};

export type AudioUploadBufferMeta = {
  languageId: string;
  dialectId?: string;
  title?: string;
  description?: string;
  recordingType: string;
  location?: string;
  recordedAt?: string;
  durationMs: number;
  transcription?: { nativeText?: string; romanization?: string; ipa?: string; englishTranslation?: string };
};

export type SceneBufferMeta = {
  sceneId: string;
  languageId: string;
  dialectId?: string;
  durationMs: number;
};

export type PendingSubmissionItem = {
  id: string;
  moduleType: ModuleType;
  status: "pending" | "processing" | "failed";
  errorMessage: string | null;
  createdAt: string;
  // The exact word/sentence/scene this submission was for -- `id` is the
  // deep-link target (null for TRANSCRIPTION, which is a fresh upload with
  // no pre-existing object to point back to), `label` is a human-readable
  // fallback string when that's the best available.
  target: { id: string | null; label: string; synonymIndex?: number } | null;
};

function submitToBuffer(
  endpoint: "word" | "translation" | "audio-upload" | "scene",
  meta: object,
  audio: File,
): Promise<{ bufferId: string; status: "pending" }> {
  const form = new FormData();
  form.append("meta", JSON.stringify(meta));
  form.append("file", audio, audio.name);
  return apiClient
    .post<{ bufferId: string; status: "pending" }>(`/api/v1/contributions/buffer/${endpoint}`, form)
    .then((r) => r.data);
}

/** Only Module 2 (Upload Audio) takes an optional second file -- a reference photo. */
function submitAudioUploadToBuffer(
  meta: object,
  audio: File,
  photo?: File,
): Promise<{ bufferId: string; status: "pending" }> {
  const form = new FormData();
  form.append("meta", JSON.stringify(meta));
  form.append("file", audio, audio.name);
  if (photo) form.append("photo", photo, photo.name);
  return apiClient
    .post<{ bufferId: string; status: "pending" }>("/api/v1/contributions/buffer/audio-upload", form)
    .then((r) => r.data);
}

export type SubmitTranslationInput = {
  nativeText?: string;
  romanization?: string;
  ipa?: string;
  audioFileId: string;
  languageId: string;
  dialectId?: string;
  deviceId?: string;
  appVersion?: string;
  clientType?: string;
};
export type SubmitTranslationResponse = { contributionId: string; translationId: string; pointsAwarded: number };

export type Scene = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  difficulty: SceneDifficulty;
  estimatedDurationSeconds: number | null;
  isActive: boolean;
  isDaily: boolean;
  createdAt: string;
  createdBy: string | null;
  imageUrl: string | null;
  imageMediaId: string | null;
  hasContributed?: boolean;
};
export type ScenesResponse = { items: Scene[]; limit: number; offset: number; total: number };

export type SubmitSceneInput = {
  audioFileId: string;
  durationMs: number;
  languageId: string;
  dialectId?: string;
  deviceId?: string;
  appVersion?: string;
  clientType?: string;
};
export type SubmitSceneResponse = {
  contributionId: string;
  sceneContributionId: string;
  pointsAwarded: number;
  bonusBreakdown: { base: number; longBonus: number; dailyBonus: number; expertBonus: number };
};

export type ReviewQueueItem = {
  contributionId: string;
  moduleType: ModuleType;
  status: string;
  submittedAt: string;
  contributor: { id: string; displayName: string };
  language: { id: string; code: string; nameEnglish: string } | null;
  detail: {
    // WORD
    nativeWord?: string | null;
    romanization?: string | null;
    ipa?: string | null;
    durationMs?: number | null;
    // TRANSCRIPTION (Audio Upload) / SCENE share "title"
    title?: string | null;
    recordingType?: string | null;
    nativeText?: string | null;
    // TRANSLATION
    englishText?: string | null;
    // SCENE
    difficulty?: string | null;
    // Present (possibly null) for every module -- WORD/SCENE/TRANSCRIPTION
    // always have one, TRANSLATION's is optional since its audio is optional.
    audioFileId?: string | null;
    // WORD (concept image) and SCENE (scene image).
    imageUrl?: string | null;
  };
};

export type SubmitReviewInput = { contributionId: string; decision: ReviewDecision; reason?: string; notes?: string };
export type SubmitReviewResponse = {
  reviewId: string;
  decision: ReviewDecision;
  contributorPointsAwarded: number;
  newStatus: string;
  levelChange: { oldLevel: ContributorLevel; newLevel: ContributorLevel } | null;
};

export type LeaderboardQuery = { limit?: number; offset?: number; period?: "all_time" | "weekly" | "monthly" };
export type LeaderboardRow = {
  rank: number;
  userId: string;
  displayName: string;
  level: ContributorLevel;
  totalPoints: number;
  verifiedContributions: number;
  currentStreak: number;
  language: { id: string; code: string; nameEnglish: string } | null;
};

export type CorpusStats = {
  totalActiveContributors: number;
  totalContributions: number;
  verifiedContributions: number;
  audioHours: number;
  countByModuleType: Record<string, number>;
  activeLanguages: number;
  activeDialects: number;
};

export type CorpusCategoryCoverage = {
  id: string;
  slug: string;
  name: string;
  totalConcepts: number;
  // Module 1 (word recording) coverage ONLY -- scene_concepts (the image
  // coverage map) is admin-only and must never appear in this response.
  conceptsWithRecordings: number;
  wordRecordingCoveragePct: number;
};

export type CorpusLanguageBreakdown = {
  id: string;
  code: string;
  nameEnglish: string;
  contributionCount: number;
};

export type Badge = {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  category: string;
};
export type UserBadgesResponse = {
  earned: (Badge & { earnedAt: string })[];
  available: Badge[];
};

/* -------------------------------------------------------------------------- */
/*                                    Forum                                   */
/* -------------------------------------------------------------------------- */

export type ForumReactionType = "like" | "dislike" | "laugh" | "love" | "wow" | "sad" | "angry";
export type ForumReactionCounts = Partial<Record<ForumReactionType, number>>;
export type ForumAuthor = { id: string; displayName: string; avatarUrl: string | null };
export type ForumConceptPreview = { id: string; labelEnglish: string; imageUrl: string | null };
export type ForumSentencePreview = { id: string; englishText: string };

export type ForumPollOption = { id: string; label: string; voteCount: number };
export type ForumPoll = { options: ForumPollOption[]; totalVotes: number; myOptionId: string | null };

export type ForumPost = {
  id: string;
  body: string;
  imageUrl: string | null;
  author: ForumAuthor;
  createdAt: string;
  concept: ForumConceptPreview | null;
  sentence: ForumSentencePreview | null;
  reactionCounts: ForumReactionCounts;
  myReaction: ForumReactionType | null;
  commentCount: number;
  poll: ForumPoll | null;
};
export type ForumPostsResponse = { items: ForumPost[]; limit: number; offset: number; total: number };

export type ForumComment = {
  id: string;
  parentCommentId: string | null;
  body: string;
  author: ForumAuthor;
  createdAt: string;
  reactionCounts: ForumReactionCounts;
  myReaction: ForumReactionType | null;
  replies: ForumComment[];
};

export type ForumPostDetail = Omit<ForumPost, "commentCount"> & { comments: ForumComment[] };

/* -------------------------------------------------------------------------- */
/*                                    Admin                                   */
/* -------------------------------------------------------------------------- */

export type ContributionStatusValue = "draft" | "pending" | "under_review" | "verified" | "needs_correction" | "rejected";

// detail's shape varies by moduleType -- these are the fields the row UI
// reads directly (word/sentence text next to the audio player); the rest of
// whatever the backend sends is preserved for the raw "Details" JSON dump.
export type AdminContributionDetail = Record<string, unknown> & {
  conceptLabelEnglish?: string | null; // WORD
  nativeWord?: string | null; // WORD
  englishText?: string | null; // TRANSLATION
  nativeText?: string | null; // TRANSLATION
  title?: string | null; // TRANSCRIPTION / SCENE
};

export type AdminContributionListItem = {
  contributionId: string;
  moduleType: ModuleType;
  status: ContributionStatusValue;
  submittedAt: string;
  remarks: string | null;
  contributor: { id: string; displayName: string; email: string };
  detail: AdminContributionDetail;
};
export type AdminContributionsResponse = {
  items: AdminContributionListItem[];
  limit: number;
  offset: number;
  total: number;
};

// Every filter below accepts either one value or an array (multi-select) --
// arrays are joined into a comma-separated query param, matching the
// backend's csvOf()/csvOfUuid() parsing in admin.routes.ts.
export type AdminContributionsQuery = {
  status?: ContributionStatusValue | ContributionStatusValue[];
  module_type?: ModuleType | ModuleType[];
  language_id?: string | string[];
  dialect_id?: string | string[];
  user_id?: string;
  search?: string;
  tribe_id?: string | string[];
  sub_tribe_id?: string | string[];
  country?: string;
  city?: string;
  village_id?: string | string[];
  quarter_id?: string | string[];
  gender?: GenderOption | GenderOption[];
  education_level?: EducationLevel | EducationLevel[];
  profession?: string;
  limit?: number;
  offset?: number;
};

export type ContributionKeyword = { id: string; keyword: string; audioFileId: string | null };

export type ContributionReview = {
  id: string;
  decision: ReviewDecision;
  reason: string | null;
  notes: string | null;
  statusBefore: string | null;
  statusAfter: string | null;
  createdAt: string;
  reviewerId: string | null;
  reviewerName: string | null;
  reviewerEmail: string | null;
};

export type ContributionReviewsResponse = {
  items: ContributionReview[];
  tally: { valid: number; invalid: number; cannot_decide: number; needs_correction: number };
  total: number;
};

export type UpdateContributionStatusInput = { status: ContributionStatusValue; reason?: string };

export type AdminAnalytics = {
  contributionsPerDay: { day: string; count: number }[];
  topContributors: { userId: string; displayName: string; verifiedContributions: number; totalPoints: number }[];
  reviewQueueDepth: number;
  audioStorage: { totalBytes: number; totalDurationMs: number; fileCount: number };
  totalUsers: number;
  contributionsToday: number;
  verifiedToday: number;
};

export type AdminUser = {
  id: string;
  email: string;
  displayName: string;
  role: string;
  isActive: boolean;
  isSuspended: boolean;
  suspendedReason: string | null;
  suspendedUntil: string | null;
  isRestricted: boolean;
  restrictedReason: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  totalContributions: number | null;
  verifiedContributions: number | null;
  totalPoints: number | null;
  level: ContributorLevel | null;
  reviewsCompleted: number | null;
  gender: GenderOption | null;
  age: number | null;
  city: string | null;
  country: string | null;
  motherTongue: string | null;
  tribeName: string | null;
};

export type AdminUsersResponse = { items: AdminUser[]; limit: number; offset: number; total: number };

export type AdminUserOption = { id: string; displayName: string; email: string };

function filenameFromResponse(headers: unknown, fallback: string) {
  const raw = (headers as Record<string, string> | undefined)?.["content-disposition"];
  const match = raw ? /filename="?([^"]+)"?/.exec(raw) : null;
  return match?.[1] ?? fallback;
}

/**
 * Repeatedly calls a limit/offset-paginated endpoint until every item has
 * been fetched, concatenating the results -- used to show a whole list on
 * one page (no Previous/Next) regardless of how many rows it has.
 * `pageSize` should be the endpoint's own max `limit` so each round trip
 * pulls as much as the backend allows.
 */
export async function fetchAllPages<T>(
  fetchPage: (params: { limit: number; offset: number }) => Promise<{ items: T[]; total: number }>,
  pageSize: number,
): Promise<T[]> {
  let offset = 0;
  const all: T[] = [];
  for (;;) {
    const res = await fetchPage({ limit: pageSize, offset });
    all.push(...res.items);
    offset += res.items.length;
    if (res.items.length === 0 || offset >= res.total) break;
  }
  return all;
}

/** Turns an API blob response into a browser download without leaking the object URL. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Mirrors the admin contributions filters: array values are sent as one comma-separated param so a single dropdown can select several options. */
export type AdminUsersQuery = {
  role?: string | string[];
  search?: string;
  status?: UserStatusFilter | UserStatusFilter[];
  gender?: GenderOption | GenderOption[];
  education_level?: EducationLevel | EducationLevel[];
  tribe_id?: string | string[];
  sub_tribe_id?: string | string[];
  village_id?: string | string[];
  quarter_id?: string | string[];
  country?: string;
  city?: string;
  mother_tongue?: string;
  profession?: string;
  min_age?: number;
  max_age?: number;
  level?: ContributorLevel | ContributorLevel[];
  min_contributions?: number;
  max_contributions?: number;
  min_verified?: number;
  min_points?: number;
  max_points?: number;
  min_reviews?: number;
  activity?: "contributed" | "never_contributed";
  joined_from?: string;
  joined_to?: string;
  sort?: UserSortOption;
  limit?: number;
  offset?: number;
};

export type UserStatusFilter = "active" | "restricted" | "suspended";
export type UserSortOption = "created_desc" | "created_asc" | "contributions_desc" | "points_desc" | "name_asc";
export type ReportFormat = "csv" | "pdf";

/** Bulk permanent delete is per-item best-effort: anything still referenced by contributor recordings is skipped, not failed. */
export type BulkPermanentDeleteResult = { deleted: number; skipped: { id: string; reason: string }[] };

export type AdminUserDetail = {
  id: string;
  email: string;
  displayName: string;
  role: string;
  avatarUrl: string | null;
  biography: string | null;
  isActive: boolean;
  isSuspended: boolean;
  suspendedReason: string | null;
  suspendedUntil: string | null;
  isRestricted: boolean;
  restrictedReason: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  // Signup form (contributor_demographics) -- null if onboarding was never completed.
  fullName: string | null;
  age: number | null;
  dateOfBirth: string | null;
  gender: GenderOption | null;
  motherTongue: string | null;
  country: string | null;
  city: string | null;
  dialect: string | null;
  educationLevel: EducationLevel | null;
  profession: string | null;
  tribeName: string | null;
  subTribeName: string | null;
  villageName: string | null;
  quarterName: string | null;
  // Activity summary (user_stats).
  level: ContributorLevel | null;
  totalPoints: number | null;
  pointsThisWeek: number | null;
  pointsThisMonth: number | null;
  totalContributions: number | null;
  verifiedContributions: number | null;
  pendingContributions: number | null;
  rejectedContributions: number | null;
  wordContributions: number | null;
  audioContributions: number | null;
  translationContributions: number | null;
  sceneContributionsCount: number | null;
  verifiedWords: number | null;
  verifiedAudios: number | null;
  verifiedTranslations: number | null;
  verifiedScenes: number | null;
  reviewsCompleted: number | null;
  totalAudioDurationMs: number | null;
  lastContributionAt: string | null;
  lastContributionModule: ModuleType | null;
};

export type AdminSuggestion = {
  id: string;
  message: string;
  imageUrl: string | null;
  conceptId: string | null;
  conceptLabel: string | null;
  sceneId: string | null;
  sceneTitle: string | null;
  isReviewed: boolean;
  reviewedAt: string | null;
  createdAt: string;
  userId: string;
  userDisplayName: string;
  userEmail: string;
};

export type AdminSuggestionsResponse = { items: AdminSuggestion[]; limit: number; offset: number; total: number };

export type AdminConceptInput = { categoryId: string; labelEnglish: string; description?: string };
export type AdminConceptUpdateInput = Partial<{
  categoryId: string;
  labelEnglish: string;
  description: string;
  isActive: boolean;
  sortOrder: number;
  showLabelWhenNoImage: boolean;
}>;
export type BulkEditConceptsInput = { ids: string[]; categoryId?: string; isActive?: boolean; showLabelWhenNoImage?: boolean };

export type AdminSceneInput = {
  slug: string;
  title: string;
  description?: string;
  difficulty?: SceneDifficulty;
  estimatedDurationSeconds?: number;
};
export type AdminSceneUpdateInput = Partial<{
  slug: string;
  title: string;
  description: string;
  difficulty: SceneDifficulty;
  estimatedDurationSeconds: number;
  isActive: boolean;
  isDaily: boolean;
}>;

export type AdminSceneConceptInput = { sceneId: string; conceptId: string; categoryId: string; importance?: number };
export type BulkEditScenesInput = { ids: string[]; difficulty?: SceneDifficulty; isActive?: boolean };
export type SceneImageKeyword = { id: string; keyword: string };

/** Every sentence is created with a category and all three languages. */
export type AdminSentenceInput = { categoryId: string; englishText: string; urduText: string; persianText: string };
export type AdminSentenceUpdate = Partial<AdminSentenceInput> & { sortOrder?: number; isActive?: boolean };
export type BulkUploadResult = { created: number; errors: { row: number; message: string }[] };

export type OpenverseImageResult = {
  id: string;
  title: string | null;
  creator: string | null;
  creatorUrl: string | null;
  url: string;
  thumbnail: string | null;
  foreignLandingUrl: string;
  license: string;
  licenseVersion: string | null;
  provider: string | null;
  width: number | null;
  height: number | null;
  attribution: string;
};

export type OpenverseSearchResponse = { results: OpenverseImageResult[]; resultCount: number; pageCount: number; page: number };

export type WikimediaImageResult = {
  id: string;
  title: string | null;
  creator: string | null;
  creatorUrl: string | null;
  url: string;
  thumbnail: string | null;
  foreignLandingUrl: string;
  license: string;
  licenseVersion: string | null;
  provider: string | null;
  width: number | null;
  height: number | null;
  attribution: string;
};

export type WikimediaSearchResponse = { results: WikimediaImageResult[]; resultCount: number; pageCount: number; page: number };

/** One row of concept_media/scene_media -- sourceProvider/sourceUrl/attribution are only ever populated for an Openverse- or Wikimedia-sourced image. */
export type ConceptMedia = {
  id: string;
  conceptId: string;
  storageKey: string;
  publicUrl: string | null;
  mimeType: string;
  fileSizeBytes: number | null;
  isPrimary: boolean;
  sourceProvider: string | null;
  sourceUrl: string | null;
  attribution: string | null;
  createdAt: string;
};

export type SceneMedia = {
  id: string;
  sceneId: string;
  storageKey: string;
  publicUrl: string | null;
  mimeType: string;
  isPrimary: boolean;
  sourceProvider: string | null;
  sourceUrl: string | null;
  attribution: string | null;
  createdAt: string;
};
export type AdminSentence = {
  id: string;
  englishText: string;
  urduText: string;
  persianText: string;
  sortOrder: number;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  category: { id: string; name: string | null; slug: string | null } | null;
};
export type BulkEditSentencesInput = { ids: string[]; categoryId?: string; isActive?: boolean };
export type AdminSentencesResponse = { items: AdminSentence[]; limit: number; offset: number; total: number };

export type AdminSentenceCategory = {
  id: string;
  slug: string;
  nameEnglish: string;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  sentenceCount: number;
  activeSentenceCount: number;
};
/** One imported sentence: its category (by name or slug) and its text in all three languages. */
export type SentenceImportItem = { category: string; english: string; urdu: string; persian: string };
export type SentenceImportResult = BulkUploadResult & { categoriesCreated: number };

export type GamificationConfigRow = {
  id: string;
  configKey: string;
  configValue: { value: number } | Record<string, unknown>;
  description: string;
  module: string | null;
  isActive: boolean;
  updatedBy: string | null;
  updatedAt: string;
};

export type FeatureFlag = {
  id: string;
  flagKey: string;
  isEnabled: boolean;
  description: string;
  rolloutPercent: number;
  updatedBy: string | null;
  updatedAt: string;
};

export type AuditLog = {
  id: string;
  actorId: string | null;
  actorRole: string | null;
  actorDisplayName: string | null;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  createdAt: string;
};

export type AuditLogsResponse = { items: AuditLog[]; limit: number; offset: number; total: number };

/**
 * Returned (with a 202) instead of the normal create/delete response body
 * whenever a volunteer without auto-approve submits a gated action --
 * narrow with `"pending" in result` before treating the result as the real
 * created/deleted resource.
 */
export type PendingResult = { pending: true; id: string; message: string };

export type PendingTargetType = "category" | "concept" | "scene" | "sentence" | "concept_media" | "scene_media";
export type PendingAction = "create" | "delete";
export type PendingStatus = "pending" | "approved" | "rejected";

export type PendingChange = {
  id: string;
  volunteerId: string;
  targetType: PendingTargetType;
  action: PendingAction;
  payload: Record<string, unknown>;
  status: PendingStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  resultResourceId: string | null;
  createdAt: string;
  /** Human-readable description of the change, e.g. a concept's label or "Delete: X". */
  label: string;
};

export type VolunteerListItem = {
  id: string;
  email: string;
  displayName: string;
  autoApproveVolunteer: boolean;
  createdAt: string;
  totalPoints: number | null;
  pendingCount: number;
};

export type VolunteerActivity = { pendingChanges: PendingChange[]; auditLog: AuditLog[] };

/* -------------------------------------------------------------------------- */
/*                                  Publishing                                */
/* -------------------------------------------------------------------------- */

export const CONCEPT_GRAMMATICAL_GENDER_OPTIONS = ["male", "female", "neutral"] as const;
export type ConceptGrammaticalGender = (typeof CONCEPT_GRAMMATICAL_GENDER_OPTIONS)[number];

export const CONCEPT_PART_OF_SPEECH_OPTIONS = [
  "noun",
  "pronoun",
  "adjective",
  "adverb",
  "verb",
  "helping_verb",
  "adposition",
  "conjunction",
] as const;
export type ConceptPartOfSpeech = (typeof CONCEPT_PART_OF_SPEECH_OPTIONS)[number];

export const CONCEPT_GRAMMATICAL_NUMBER_OPTIONS = ["singular", "plural", "dual"] as const;
export type ConceptGrammaticalNumber = (typeof CONCEPT_GRAMMATICAL_NUMBER_OPTIONS)[number];

/** Hand-entered per-RECORDING grammar metadata, set in the Publishing module post-processing -- null means not set yet. Word recordings only; a translation never has these. */
export type RecordingGrammar = {
  grammaticalGender: ConceptGrammaticalGender | null;
  partOfSpeech: ConceptPartOfSpeech | null;
  grammaticalNumber: ConceptGrammaticalNumber | null;
};

export type PublishingConceptItem = { id: string; labelEnglish: string; categoryName: string; eligibleCount: number; publishedCount: number };
export type PublishingSentenceItem = { id: string; englishText: string; categoryName: string | null; eligibleCount: number; publishedCount: number };
export type PublishingListResponse<T> = { items: T[]; total: number; limit: number; offset: number };

/** Same contributor-attribute filter set as the Contributions admin page's getContributions params, applied here to narrow which concepts/sentences show up. */
export type PublishingQueryParams = {
  search?: string;
  categoryId?: string;
  status?: ContributionStatusValue[];
  languageId?: string[];
  dialectId?: string[];
  userId?: string;
  tribeId?: string[];
  subTribeId?: string[];
  country?: string;
  city?: string;
  villageId?: string[];
  quarterId?: string[];
  gender?: GenderOption[];
  educationLevel?: EducationLevel[];
  profession?: string;
  limit?: number;
  offset?: number;
};

/** The three text fields exported to dictionary / language-learning apps -- Native script, Roman (romanization) and IPA. Null = none. */
export type PublishedText = {
  nativeText: string | null;
  romanization: string | null;
  ipa: string | null;
};

/** One contributor's recording, as shown in the curation UI -- city/tribe/village are already null here unless that contributor opted in, same privacy gate the public API applies. */
export type PublishableRecording = {
  id: string;
  /** Exactly what the contributor typed (never edited). `notes` is a translation-only free-text field. */
  provided: PublishedText & { notes: string | null };
  /** What the public API exports for this recording: the contributor's text until an admin sets it (`isCurated`). For an unpublished recording, what would be exported if it were published now. */
  exported: PublishedText & { isCurated: boolean };
  audioUrl: string;
  durationMs: number | null;
  contributorName: string;
  language: string | null;
  dialect: string | null;
  status: ContributionStatusValue;
  city: string | null;
  tribe: string | null;
  village: string | null;
  locationShared: boolean;
  isPublished: boolean;
  publicationId: string | null;
  sortOrder: number;
} & RecordingGrammar;

/** Same array-to-CSV flattening api.admin.getContributions uses -- the backend's csvOf() query parsers expect one comma-joined string per filter, not axios's default repeated-key array serialization. */
function flattenPublishingParams(params?: PublishingQueryParams): Record<string, string | number | undefined> | undefined {
  if (!params) return undefined;
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]));
}

/* -------------------------------------------------------------------------- */
/*                                     API                                    */
/* -------------------------------------------------------------------------- */

export const api = {
  auth: {
    // Also establishes the session (like login()) -- a freshly registered
    // user is logged in immediately, and without this, an immediate
    // api.users.getMe() call would have neither an in-memory access token
    // nor a session to fall back on. The refresh token itself arrives as an
    // httpOnly cookie (set by the backend response, never in this JSON body).
    // termsVersion must be the exact version string from api.terms.get() --
    // the backend re-validates it matches the current version server-side
    // (see auth.service.ts) rather than trusting a client-only checkbox.
    register: async (email: string, password: string, termsVersion: string) => {
      const data = await apiClient
        .post<AuthResponse>("/api/v1/auth/register", { email, password, termsVersion })
        .then((r) => r.data);
      setAccessToken(data.accessToken);
      setSessionHint(true);
      return data;
    },

    // Access token stays in memory only; the refresh token arrives as an
    // httpOnly cookie this JS never touches directly.
    login: async (email: string, password: string) => {
      const data = await apiClient.post<AuthResponse>("/api/v1/auth/login", { email, password }).then((r) => r.data);
      setAccessToken(data.accessToken);
      setSessionHint(true);
      return data;
    },

    logout: async () => {
      // The refresh cookie is sent automatically (withCredentials); the
      // backend reads and revokes it, and clears the cookie on its response.
      await apiClient.post("/api/v1/auth/logout").catch(() => {
        // Best-effort -- local session is cleared below regardless.
      });
      setAccessToken(null);
      setSessionHint(false);
    },

    refresh: async () => {
      if (!hasStoredRefreshToken()) {
        throw new Error("No session to refresh");
      }
      const data = await apiClient.post<TokenPair>("/api/v1/auth/refresh").then((r) => r.data);
      setAccessToken(data.accessToken);
      return data;
    },

    changePassword: (currentPassword: string, newPassword: string) =>
      apiClient.post<{ success: boolean }>("/api/v1/auth/change-password", { currentPassword, newPassword }).then((r) => r.data),

    /** Always resolves the same way regardless of whether the email matches an account -- don't build UI that treats a rejection differently from a success here. */
    forgotPassword: (email: string) =>
      apiClient.post<{ success: boolean; message: string }>("/api/v1/auth/forgot-password", { email }).then((r) => r.data),
    resetPassword: (token: string, newPassword: string) =>
      apiClient.post<{ success: boolean }>("/api/v1/auth/reset-password", { token, newPassword }).then((r) => r.data),
  },

  terms: {
    get: () => apiClient.get<TermsResponse>("/api/v1/terms").then((r) => r.data),
  },

  users: {
    getMe: () => apiClient.get<UserProfile>("/api/v1/users/me").then((r) => r.data),
    updateMe: (data: UpdateMeInput) => apiClient.put<UserProfile>("/api/v1/users/me", data).then((r) => r.data),
    getStats: () => apiClient.get<UserStatsResponse>("/api/v1/users/me/stats").then((r) => r.data),
    getContributions: (params?: ContributionsQuery) =>
      apiClient.get<ContributionsResponse>("/api/v1/users/me/contributions", { params }).then((r) => r.data),
    uploadAvatar: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient.post<UserProfile>("/api/v1/users/me/avatar", form).then((r) => r.data);
    },
    deleteAccount: () => apiClient.delete<{ deleted: boolean }>("/api/v1/users/me").then((r) => r.data),
    /** conceptId/sceneId tag a suggestion as being about that specific corpus item (e.g. the "suggest a better image" button) -- omit both for general feedback. */
    submitSuggestion: (data: { message: string; image?: File; conceptId?: string; sceneId?: string }) => {
      const form = new FormData();
      form.append("message", data.message);
      if (data.image) form.append("file", data.image);
      if (data.conceptId) form.append("conceptId", data.conceptId);
      if (data.sceneId) form.append("sceneId", data.sceneId);
      return apiClient
        .post<{ id: string; message: string; imageUrl: string | null; createdAt: string }>("/api/v1/users/me/suggestions", form)
        .then((r) => r.data);
    },
  },

  notifications: {
    getAll: (params?: { limit?: number; offset?: number }) =>
      apiClient.get<NotificationItem[]>("/api/v1/notifications", { params }).then((r) => r.data),
    markRead: (id: string) =>
      apiClient.post<{ id: string; readAt: string }>(`/api/v1/notifications/${id}/read`).then((r) => r.data),
  },

  languages: {
    getAll: () => apiClient.get<Language[]>("/api/v1/languages").then((r) => r.data),
  },

  geo: {
    getCountries: () =>
      apiClient.get<{ items: { code: string; name: string }[] }>("/api/v1/geo/countries").then((r) => r.data.items),
    getCities: (country: string) =>
      apiClient.get<{ items: string[] }>("/api/v1/geo/cities", { params: { country } }).then((r) => r.data.items),
  },

  demographics: {
    getMotherTongues: () =>
      apiClient.get<{ items: string[] }>("/api/v1/users/mother-tongues").then((r) => r.data.items),
    getTribes: () =>
      apiClient.get<{ items: NamedOption[] }>("/api/v1/users/tribes").then((r) => r.data.items),
    getSubTribes: (tribeId: string) =>
      apiClient
        .get<{ items: NamedOption[] }>(`/api/v1/users/tribes/${tribeId}/sub-tribes`)
        .then((r) => r.data.items),
    getSubTribeChildren: (subTribeId: string) =>
      apiClient
        .get<{ items: NamedOption[] }>(`/api/v1/users/sub-tribes/${subTribeId}/sub-tribes`)
        .then((r) => r.data.items),
    getVillages: (country: string, city: string) =>
      apiClient
        .get<{ items: NamedOption[] }>("/api/v1/users/villages", { params: { country, city } })
        .then((r) => r.data.items),
    getQuarters: (villageId: string) =>
      apiClient
        .get<{ items: NamedOption[] }>(`/api/v1/users/villages/${villageId}/quarters`)
        .then((r) => r.data.items),
    getMe: () =>
      apiClient.get<ContributorDemographics | null>("/api/v1/users/me/demographics").then((r) => r.data),
    submit: (data: SubmitDemographicsInput) =>
      apiClient.post<ContributorDemographics>("/api/v1/users/me/demographics", data).then((r) => r.data),
    fillOptional: (data: FillOptionalDemographicsInput) =>
      apiClient.put<ContributorDemographics>("/api/v1/users/me/demographics/optional", data).then((r) => r.data),
  },

  categories: {
    // Pass `module: "scenes"` to get only categories at least one scene is actually tagged with
    // (scenes have no category of their own -- see loadActiveCategoriesForScenes on the backend).
    getAll: (params?: { module?: "scenes" }) => apiClient.get<Category[]>("/api/v1/categories", { params }).then((r) => r.data),
    // id can originate from a URL query param a victim didn't type themselves
    // (a shared link) -- encodeURIComponent so a crafted value like "../x"
    // can't redirect this authenticated call to a different API path.
    getById: (id: string) => apiClient.get<Category>(`/api/v1/categories/${encodeURIComponent(id)}`).then((r) => r.data),
  },

  concepts: {
    getAll: (params?: ConceptsQuery) => apiClient.get<ConceptsResponse>("/api/v1/concepts", { params }).then((r) => r.data),
    // Same reasoning as categories.getById above -- id can come from ?conceptId= in a shared link.
    getById: (id: string) => apiClient.get<ConceptDetail>(`/api/v1/concepts/${encodeURIComponent(id)}`).then((r) => r.data),
    // Not in the original spec list for this file, but required for Module 1
    // ("shows current concept") -- there's no other way to pick a concept to
    // show. Backed by word.routes.ts's GET /concepts/next.
    getNext: (categoryId?: string) =>
      apiClient
        .get<NextConceptResponse>("/api/v1/concepts/next", { params: categoryId ? { categoryId } : undefined })
        .then((r) => r.data),
  },

  audio: {
    getPlayUrl: (id: string) => apiClient.get<PlayUrlResponse>(`/api/v1/audio/${id}/play-url`).then((r) => r.data),
  },

  // Fast-path contribution submission: a single multipart POST hands the
  // audio + form fields straight to the backend, which acks immediately and
  // finishes the R2 upload + DB write in the background -- the caller never
  // waits on either. See buffer.routes.ts / submission-buffer.service.ts.
  buffer: {
    submitWord: (meta: WordBufferMeta, audio: File) => submitToBuffer("word", meta, audio),
    submitTranslation: (meta: TranslationBufferMeta, audio: File) => submitToBuffer("translation", meta, audio),
    submitAudioUpload: (meta: AudioUploadBufferMeta, audio: File, photo?: File) => submitAudioUploadToBuffer(meta, audio, photo),
    submitScene: (meta: SceneBufferMeta, audio: File) => submitToBuffer("scene", meta, audio),
    getMine: () =>
      apiClient.get<{ items: PendingSubmissionItem[] }>("/api/v1/contributions/buffer/mine").then((r) => r.data.items),
  },

  contributions: {
    submitWord: (data: SubmitWordInput) =>
      apiClient.post<SubmitWordResponse>("/api/v1/contributions/word", data).then((r) => r.data),
    getWordLimits: (conceptId: string) =>
      apiClient.get<RecordedSynonyms>(`/api/v1/contributions/word/${conceptId}/limits`).then((r) => r.data),
    submitAudio: (data: SubmitAudioInput) =>
      apiClient.post<SubmitAudioResponse>("/api/v1/contributions/audio", data).then((r) => r.data),
    addTranscription: (id: string, data: AddTranscriptionInput) =>
      apiClient.post<AddTranscriptionResponse>(`/api/v1/contributions/audio/${id}/transcription`, data).then((r) => r.data),
    addSegment: (id: string, data: AddSegmentInput) =>
      apiClient.post<AddSegmentResponse>(`/api/v1/contributions/audio/${id}/segments`, data).then((r) => r.data),
    /** Search across every category and all three languages. */
    searchSentences: (params?: {
      search?: string;
      filter?: "translated" | "untranslated";
      categoryId?: string;
      limit?: number;
      offset?: number;
    }) => apiClient.get<SentencesResponse>("/api/v1/sentences", { params }).then((r) => r.data),
    // Same reasoning as categories.getById above -- id can come from ?sentenceId= in a shared link.
    getSentenceById: (id: string) => apiClient.get<SentenceItem>(`/api/v1/sentences/${encodeURIComponent(id)}`).then((r) => r.data),
    /** The category tiles (with my progress). Sentences are browsed by category, in order -- not at random. */
    getSentenceCategories: () => apiClient.get<SentenceCategoriesResponse>("/api/v1/sentence-categories").then((r) => r.data),
    getCategorySentences: (
      categoryId: string,
      params?: { search?: string; filter?: "translated" | "untranslated"; limit?: number; offset?: number },
    ) => apiClient.get<CategorySentencesResponse>(`/api/v1/sentence-categories/${categoryId}/sentences`, { params }).then((r) => r.data),
    /** The next sentence I haven't translated, in the category's order. Pass `after` to continue from a sentence. 404 NO_SENTENCES_AVAILABLE when there is none. */
    getNextSentence: (categoryId: string, after?: string) =>
      apiClient.get<SentenceItem>("/api/v1/sentences/next", { params: { categoryId, after } }).then((r) => r.data),
    submitTranslation: (sentenceId: string, data: SubmitTranslationInput) =>
      apiClient.post<SubmitTranslationResponse>(`/api/v1/sentences/${sentenceId}/translation`, data).then((r) => r.data),
  },

  scenes: {
    getAll: (params?: {
      search?: string;
      createdFrom?: string;
      createdTo?: string;
      categoryId?: string;
      hasImage?: "yes" | "no";
      /** Volunteer's "my own additions" filter -- true restricts the list to scenes this caller created. */
      mine?: boolean;
      /** Admin-only (silently ignored otherwise) -- includes hidden (isActive false, not deleted) scenes. */
      includeHidden?: boolean;
      limit?: number;
      offset?: number;
    }) => apiClient.get<ScenesResponse>("/api/v1/scenes", { params }).then((r) => r.data),
    getDaily: () => apiClient.get<Scene>("/api/v1/scenes/daily").then((r) => r.data),
    getRandom: (excludeId?: string) =>
      apiClient.get<Scene>("/api/v1/scenes/random", { params: excludeId ? { exclude: excludeId } : undefined }).then((r) => r.data),
    // Same reasoning as categories.getById above -- id can come from ?sceneId= in a shared link.
    getById: (id: string) => apiClient.get<Scene>(`/api/v1/scenes/${encodeURIComponent(id)}`).then((r) => r.data),
    submitContribution: (sceneId: string, data: SubmitSceneInput) =>
      apiClient.post<SubmitSceneResponse>(`/api/v1/scenes/${sceneId}/contributions`, data).then((r) => r.data),
  },

  reviews: {
    getQueue: (moduleType?: ModuleType) =>
      apiClient
        .get<ReviewQueueItem[]>("/api/v1/reviews/queue", { params: moduleType ? { moduleType } : undefined })
        .then((r) => r.data),
    submitReview: (data: SubmitReviewInput) =>
      apiClient.post<SubmitReviewResponse>("/api/v1/reviews", data).then((r) => r.data),
  },

  leaderboard: {
    getGlobal: (params?: LeaderboardQuery) =>
      apiClient.get<LeaderboardRow[]>("/api/v1/leaderboard", { params }).then((r) => r.data),
  },

  levels: {
    getThresholds: () =>
      apiClient
        .get<Record<ContributorLevel, number>>("/api/v1/levels/thresholds")
        .then((r) => r.data),
  },

  corpus: {
    getStats: () => apiClient.get<CorpusStats>("/api/v1/corpus/stats").then((r) => r.data),
    getCategories: () => apiClient.get<CorpusCategoryCoverage[]>("/api/v1/corpus/categories").then((r) => r.data),
    getLanguages: () => apiClient.get<CorpusLanguageBreakdown[]>("/api/v1/corpus/languages").then((r) => r.data),
  },

  badges: {
    getAll: () => apiClient.get<Badge[]>("/api/v1/badges").then((r) => r.data),
    getForUser: (userId: string) => apiClient.get<UserBadgesResponse>(`/api/v1/badges/user/${userId}`).then((r) => r.data),
  },

  forum: {
    getPosts: (params?: { limit?: number; offset?: number }) =>
      apiClient.get<ForumPostsResponse>("/api/v1/forum/posts", { params }).then((r) => r.data),
    // Same reasoning as categories.getById above -- id is the forum/[id] route param, directly URL-editable.
    getPost: (id: string) => apiClient.get<ForumPostDetail>(`/api/v1/forum/posts/${encodeURIComponent(id)}`).then((r) => r.data),
    /**
     * conceptId/sentenceId attach a "discuss this" reference (set only by
     * the "Share to Forum" link on that item's own page, never picked from
     * within the composer); image is this post's own photo (independent of,
     * and combinable with, that reference); pollOptions (2-6 labels) turns
     * this post into a poll, with the post's own body as the question.
     */
    createPost: (data: { body: string; conceptId?: string; sentenceId?: string; pollOptions?: string[]; image?: File }) => {
      const form = new FormData();
      form.append("body", data.body);
      if (data.conceptId) form.append("conceptId", data.conceptId);
      if (data.sentenceId) form.append("sentenceId", data.sentenceId);
      if (data.pollOptions?.length) form.append("pollOptions", JSON.stringify(data.pollOptions));
      if (data.image) form.append("file", data.image);
      return apiClient.post<ForumPost>("/api/v1/forum/posts", form).then((r) => r.data);
    },
    // Same reasoning as getPost above.
    deletePost: (id: string) => apiClient.delete<{ id: string; deleted: boolean }>(`/api/v1/forum/posts/${encodeURIComponent(id)}`).then((r) => r.data),
    createComment: (postId: string, data: { body: string; parentCommentId?: string }) =>
      apiClient.post<ForumComment>(`/api/v1/forum/posts/${postId}/comments`, data).then((r) => r.data),
    deleteComment: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean }>(`/api/v1/forum/comments/${id}`).then((r) => r.data),
    setPostReaction: (postId: string, reactionType: ForumReactionType) =>
      apiClient.put(`/api/v1/forum/posts/${postId}/reaction`, { reactionType }).then((r) => r.data),
    removePostReaction: (postId: string) => apiClient.delete(`/api/v1/forum/posts/${postId}/reaction`).then((r) => r.data),
    setCommentReaction: (commentId: string, reactionType: ForumReactionType) =>
      apiClient.put(`/api/v1/forum/comments/${commentId}/reaction`, { reactionType }).then((r) => r.data),
    removeCommentReaction: (commentId: string) =>
      apiClient.delete(`/api/v1/forum/comments/${commentId}/reaction`).then((r) => r.data),
    votePoll: (postId: string, optionId: string) =>
      apiClient.put<{ id: string; optionId: string }>(`/api/v1/forum/posts/${postId}/poll/vote`, { optionId }).then((r) => r.data),
    removePollVote: (postId: string) =>
      apiClient.delete<{ id: string; optionId: null }>(`/api/v1/forum/posts/${postId}/poll/vote`).then((r) => r.data),
  },

  admin: {
    getContributions: (params?: AdminContributionsQuery) => {
      const flat = params
        ? Object.fromEntries(
            Object.entries(params).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]),
          )
        : undefined;
      return apiClient.get<AdminContributionsResponse>("/api/v1/admin/contributions", { params: flat }).then((r) => r.data);
    },
    updateContributionStatus: (id: string, data: UpdateContributionStatusInput) =>
      apiClient.put<{ id: string; status: ContributionStatusValue }>(`/api/v1/admin/contributions/${id}/status`, data).then((r) => r.data),
    updateContributionRemarks: (id: string, remarks: string) =>
      apiClient.put<{ id: string; remarks: string | null }>(`/api/v1/admin/contributions/${id}/remarks`, { remarks }).then((r) => r.data),
    deleteContribution: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean }>(`/api/v1/admin/contributions/${id}`).then((r) => r.data),
    getContributionReviews: (id: string) =>
      apiClient.get<ContributionReviewsResponse>(`/api/v1/admin/contributions/${id}/reviews`).then((r) => r.data),
    getContributionKeywords: (id: string) =>
      apiClient.get<{ items: ContributionKeyword[] }>(`/api/v1/admin/contributions/${id}/keywords`).then((r) => r.data.items),
    addContributionKeyword: (id: string, keyword: string) =>
      apiClient.post<ContributionKeyword>(`/api/v1/admin/contributions/${id}/keywords`, { keyword }).then((r) => r.data),
    deleteContributionKeyword: (id: string, keywordId: string) =>
      apiClient.delete(`/api/v1/admin/contributions/${id}/keywords/${keywordId}`).then((r) => r.data),

    getAnalytics: () => apiClient.get<AdminAnalytics>("/api/v1/admin/analytics").then((r) => r.data),

    // Reverses the most recent audit-logged change to one item -- pass the
    // resourceType exactly as logged ("contribution", "concept", "scene",
    // "sentence", "user", "gamification_config", "feature_flag") and the
    // item's id (or, for the two key-based types, its configKey/flagKey).
    undo: (resourceType: string, identifier: string) =>
      apiClient.post<{ undone: boolean; revertedAction: string }>(`/api/v1/admin/undo/${resourceType}/${encodeURIComponent(identifier)}`).then((r) => r.data),

    getSuggestions: (params?: { isReviewed?: boolean; limit?: number; offset?: number }) =>
      apiClient
        .get<AdminSuggestionsResponse>("/api/v1/admin/suggestions", {
          params: params ? { ...params, isReviewed: params.isReviewed === undefined ? undefined : String(params.isReviewed) } : undefined,
        })
        .then((r) => r.data),
    markSuggestionReviewed: (id: string, isReviewed: boolean) =>
      apiClient.put<{ id: string; isReviewed: boolean; reviewedAt: string | null }>(`/api/v1/admin/suggestions/${id}/reviewed`, { isReviewed }).then((r) => r.data),

    /** Minimal id/name/email list for contributor pickers -- avoids pulling full joined user rows just to fill a <select>. */
    getUserOptions: () =>
      apiClient.get<{ items: AdminUserOption[] }>("/api/v1/admin/users/options").then((r) => r.data.items),

    getUsers: (params?: AdminUsersQuery) => {
      const flat = params
        ? Object.fromEntries(
            Object.entries(params)
              .filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0))
              .map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]),
          )
        : undefined;
      return apiClient.get<AdminUsersResponse>("/api/v1/admin/users", { params: flat }).then((r) => r.data);
    },

    /** One user's full record as a file. Returns the blob plus the filename the server chose. */
    getUserReport: (id: string, format: ReportFormat) =>
      apiClient
        .get<Blob>(`/api/v1/admin/users/${id}/report`, { params: { format }, responseType: "blob" })
        .then((r) => ({ blob: r.data, filename: filenameFromResponse(r.headers, `lexlingo-user.${format}`) })),

    /** A single consolidated file covering every selected user. */
    getUsersReport: (ids: string[], format: ReportFormat) =>
      apiClient
        .post<Blob>("/api/v1/admin/users/report", { ids, format }, { responseType: "blob" })
        .then((r) => ({ blob: r.data, filename: filenameFromResponse(r.headers, `lexlingo-users.${format}`) })),
    getUserDetail: (id: string) => apiClient.get<AdminUserDetail>(`/api/v1/admin/users/${id}`).then((r) => r.data),
    restrictUser: (id: string, reason: string) =>
      apiClient.post<{ id: string; isRestricted: boolean }>(`/api/v1/admin/users/${id}/restrict`, { reason }).then((r) => r.data),
    unrestrictUser: (id: string) =>
      apiClient.post<{ id: string; isRestricted: boolean }>(`/api/v1/admin/users/${id}/unrestrict`).then((r) => r.data),
    cooloffUser: (id: string, reason: string, days: number) =>
      apiClient
        .post<{ id: string; isSuspended: boolean; suspendedUntil: string }>(`/api/v1/admin/users/${id}/cooloff`, { reason, days })
        .then((r) => r.data),
    suspendUser: (id: string, reason: string) =>
      apiClient.post<{ id: string; isSuspended: boolean }>(`/api/v1/admin/users/${id}/suspend`, { reason }).then((r) => r.data),
    unsuspendUser: (id: string) =>
      apiClient.post<{ id: string; isSuspended: boolean }>(`/api/v1/admin/users/${id}/unsuspend`).then((r) => r.data),
    /** Any subset of email/password/displayName -- omit a field to leave it unchanged. Not usable on a super_admin target; changing another admin's credentials requires the actor to be a super_admin themselves. */
    updateUserCredentials: (id: string, data: { email?: string; password?: string; displayName?: string }) =>
      apiClient
        .post<{ id: string; email: string; displayName: string }>(`/api/v1/admin/users/${id}/credentials`, data)
        .then((r) => r.data),
    banUser: (id: string) => apiClient.delete<{ id: string; deleted: boolean }>(`/api/v1/admin/users/${id}`).then((r) => r.data),

    bulkRestrictUsers: (ids: string[], reason: string) =>
      apiClient.post<{ updated: number }>("/api/v1/admin/users/bulk-restrict", { ids, reason }).then((r) => r.data),
    bulkUnrestrictUsers: (ids: string[]) =>
      apiClient.post<{ updated: number }>("/api/v1/admin/users/bulk-unrestrict", { ids }).then((r) => r.data),
    bulkSetVolunteer: (ids: string[], enabled: boolean) =>
      apiClient
        .post<{ updated: number; skipped: { id: string; reason: string }[] }>("/api/v1/admin/users/bulk-volunteer", { ids, enabled })
        .then((r) => r.data),
    bulkBanUsers: (ids: string[]) =>
      apiClient
        .post<{ deleted: number; skipped: { id: string; reason: string }[] }>("/api/v1/admin/users/bulk-delete", { ids })
        .then((r) => r.data),

    getAudioDownloadUrl: (audioFileId: string) =>
      apiClient.get<{ url: string }>(`/api/v1/admin/audio/${audioFileId}/download-url`).then((r) => r.data),
    bulkDownloadZip: (ids: string[]) =>
      apiClient
        .post("/api/v1/admin/contributions/bulk-download-zip", { ids }, { responseType: "blob" })
        .then((r) => r.data as Blob),
    bulkUpdateContributionStatus: (ids: string[], status: ContributionStatusValue, reason?: string) =>
      apiClient.post<{ updated: number }>("/api/v1/admin/contributions/bulk-status", { ids, status, reason }).then((r) => r.data),
    bulkDeleteContributions: (ids: string[]) =>
      apiClient.post<{ deleted: number }>("/api/v1/admin/contributions/bulk-delete", { ids }).then((r) => r.data),

    // No admin-specific list endpoints exist for concepts/scenes -- the
    // public GET /concepts and GET /scenes routes have no auth requirement
    // and return everything needed, so admin pages reuse api.concepts.getAll
    // / api.scenes.getAll directly instead of duplicating them here.
    createCategory: (data: { nameEnglish: string; icon?: string; sortOrder?: number }) =>
      apiClient.post<Category | PendingResult>("/api/v1/admin/categories", data).then((r) => r.data),
    /** One category name per line -- slug auto-generated, same as the single-create form above. */
    bulkCreateCategoriesText: (names: string[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/categories/bulk-text", { names }).then((r) => r.data),
    deleteCategory: (id: string) => apiClient.delete(`/api/v1/admin/categories/${encodeURIComponent(id)}`).then((r) => r.data),
    createConcept: (data: AdminConceptInput) =>
      apiClient.post<ConceptDetail | PendingResult>("/api/v1/admin/concepts", data).then((r) => r.data),
    updateConcept: (id: string, data: AdminConceptUpdateInput) =>
      apiClient.put<ConceptDetail>(`/api/v1/admin/concepts/${id}`, data).then((r) => r.data),
    deleteConcept: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean } | PendingResult>(`/api/v1/admin/concepts/${id}`).then((r) => r.data),
    bulkDeleteConcepts: (ids: string[]) =>
      apiClient.post<{ deleted: number }>("/api/v1/admin/concepts/bulk-delete", { ids }).then((r) => r.data),
    permanentlyDeleteConcept: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean; permanent: true }>(`/api/v1/admin/concepts/${id}/permanent`).then((r) => r.data),
    bulkPermanentlyDeleteConcepts: (ids: string[]) =>
      apiClient.post<BulkPermanentDeleteResult>("/api/v1/admin/concepts/bulk-delete-permanent", { ids }).then((r) => r.data),
    bulkEditConcepts: (data: BulkEditConceptsInput) =>
      apiClient.post<{ updated: number }>("/api/v1/admin/concepts/bulk-edit", data).then((r) => r.data),
    uploadConceptMedia: (id: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/concepts/${id}/media`, form)
        .then((r) => r.data);
    },
    addConceptMediaUrl: (id: string, imageUrl: string) =>
      apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/concepts/${id}/media/url`, { imageUrl })
        .then((r) => r.data),
    bulkAddConceptMediaUrl: (items: { conceptId: string; imageUrl: string }[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/concepts/media/bulk-url", { items }).then((r) => r.data),
    addConceptMediaOpenverse: (id: string, image: OpenverseImageResult) =>
      apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/concepts/${id}/media/openverse`, { image })
        .then((r) => r.data),
    addConceptMediaWikimedia: (id: string, image: WikimediaImageResult) =>
      apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/concepts/${id}/media/wikimedia`, { image })
        .then((r) => r.data),
    /** Every image on this concept, however it got there (upload, URL, Openverse, or Wikimedia). */
    getConceptMedia: (id: string) =>
      apiClient.get<{ items: ConceptMedia[] }>(`/api/v1/admin/concepts/${id}/media`).then((r) => r.data.items),
    deleteConceptMedia: (id: string, mediaId: string) =>
      apiClient.delete<{ id: string; deleted: boolean }>(`/api/v1/admin/concepts/${id}/media/${mediaId}`).then((r) => r.data),
    /** Clears every image (upload, URL, or Openverse) on every given concept -- for the bulk-selection bar. */
    bulkDeleteConceptMedia: (conceptIds: string[]) =>
      apiClient.post<{ deleted: number }>("/api/v1/admin/concepts/media/bulk-delete", { ids: conceptIds }).then((r) => r.data),
    /** Replaces this exact image with a manually-cropped version -- id/isPrimary/attribution are unchanged, only the image itself. */
    cropConceptMedia: (id: string, mediaId: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient.put<ConceptMedia>(`/api/v1/admin/concepts/${id}/media/${mediaId}/crop`, form).then((r) => r.data);
    },
    /** Searches Openverse by each concept's own label and attaches the top result -- omit `ids` to target every concept in the corpus with no image at all. */
    bulkOpenverseAutofillConcepts: (ids?: string[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/concepts/media/openverse-autofill", { ids }).then((r) => r.data),
    /** Same idea, searching Wikimedia Commons instead. */
    bulkWikimediaAutofillConcepts: (ids?: string[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/concepts/media/wikimedia-autofill", { ids }).then((r) => r.data),
    bulkUploadConcepts: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient.post<BulkUploadResult>("/api/v1/admin/concepts/bulk", form).then((r) => r.data);
    },
    /** "label, category" per line -- lighter-weight sibling of the CSV/JSON upload above, no file required. */
    bulkCreateConceptsText: (items: { labelEnglish: string; category: string }[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/concepts/bulk-text", { items }).then((r) => r.data),

    /** Shared by both the concepts and scenes admin pages -- read-only against Openverse's own catalog. */
    searchOpenverse: (q: string, page = 1, pageSize = 20) =>
      apiClient
        .get<OpenverseSearchResponse>("/api/v1/admin/openverse/search", { params: { q, page, pageSize } })
        .then((r) => r.data),
    /** Same idea, searching Wikimedia Commons directly. */
    searchWikimedia: (q: string, page = 1, pageSize = 20) =>
      apiClient
        .get<WikimediaSearchResponse>("/api/v1/admin/wikimedia/search", { params: { q, page, pageSize } })
        .then((r) => r.data),

    createScene: (data: AdminSceneInput) =>
      apiClient.post<Scene | PendingResult>("/api/v1/admin/scenes", data).then((r) => r.data),
    updateScene: (id: string, data: AdminSceneUpdateInput) =>
      apiClient.put<Scene>(`/api/v1/admin/scenes/${id}`, data).then((r) => r.data),
    deleteScene: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean } | PendingResult>(`/api/v1/admin/scenes/${id}`).then((r) => r.data),
    bulkDeleteScenes: (ids: string[]) =>
      apiClient.post<{ deleted: number }>("/api/v1/admin/scenes/bulk-delete", { ids }).then((r) => r.data),
    permanentlyDeleteScene: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean; permanent: true }>(`/api/v1/admin/scenes/${id}/permanent`).then((r) => r.data),
    bulkPermanentlyDeleteScenes: (ids: string[]) =>
      apiClient.post<BulkPermanentDeleteResult>("/api/v1/admin/scenes/bulk-delete-permanent", { ids }).then((r) => r.data),
    bulkEditScenes: (data: BulkEditScenesInput) =>
      apiClient.post<{ updated: number }>("/api/v1/admin/scenes/bulk-edit", data).then((r) => r.data),
    uploadSceneMedia: (id: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/scenes/${id}/media`, form)
        .then((r) => r.data);
    },
    addSceneMediaUrl: (id: string, imageUrl: string) =>
      apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/scenes/${id}/media/url`, { imageUrl })
        .then((r) => r.data),
    bulkAddSceneMediaUrl: (items: { sceneId: string; imageUrl: string }[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/scenes/media/bulk-url", { items }).then((r) => r.data),
    addSceneMediaOpenverse: (id: string, image: OpenverseImageResult) =>
      apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/scenes/${id}/media/openverse`, { image })
        .then((r) => r.data),
    addSceneMediaWikimedia: (id: string, image: WikimediaImageResult) =>
      apiClient
        .post<{ id: string; publicUrl: string } | PendingResult>(`/api/v1/admin/scenes/${id}/media/wikimedia`, { image })
        .then((r) => r.data),
    /** Every image on this scene, however it got there (upload, URL, Openverse, or Wikimedia). */
    getSceneMedia: (id: string) =>
      apiClient.get<{ items: SceneMedia[] }>(`/api/v1/admin/scenes/${id}/media`).then((r) => r.data.items),
    deleteSceneMedia: (id: string, mediaId: string) =>
      apiClient.delete<{ id: string; deleted: boolean }>(`/api/v1/admin/scenes/${id}/media/${mediaId}`).then((r) => r.data),
    /** Clears every image (upload, URL, or Openverse) on every given scene -- for the bulk-selection bar. */
    bulkDeleteSceneMedia: (sceneIds: string[]) =>
      apiClient.post<{ deleted: number }>("/api/v1/admin/scenes/media/bulk-delete", { ids: sceneIds }).then((r) => r.data),
    /** Replaces this exact image with a manually-cropped version -- see cropConceptMedia. */
    cropSceneMedia: (id: string, mediaId: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient.put<SceneMedia>(`/api/v1/admin/scenes/${id}/media/${mediaId}/crop`, form).then((r) => r.data);
    },
    /** Searches Openverse by each scene's own title and attaches the top result -- omit `ids` to target every scene with no image at all. */
    bulkOpenverseAutofillScenes: (ids?: string[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/scenes/media/openverse-autofill", { ids }).then((r) => r.data),
    bulkWikimediaAutofillScenes: (ids?: string[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/scenes/media/wikimedia-autofill", { ids }).then((r) => r.data),
    bulkUploadScenes: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient.post<BulkUploadResult>("/api/v1/admin/scenes/bulk", form).then((r) => r.data);
    },
    /** One title per line -- slug auto-generated, no file required. */
    bulkCreateScenesText: (titles: string[]) =>
      apiClient.post<BulkUploadResult>("/api/v1/admin/scenes/bulk-text", { titles }).then((r) => r.data),
    createSceneConcept: (data: AdminSceneConceptInput) =>
      apiClient.post<{ id: string }>("/api/v1/admin/scene-concepts", data).then((r) => r.data),
    getSceneKeywords: (sceneId: string) =>
      apiClient.get<{ items: SceneImageKeyword[] }>(`/api/v1/admin/scenes/${sceneId}/keywords`).then((r) => r.data.items),
    addSceneKeyword: (sceneId: string, keyword: string) =>
      apiClient.post<SceneImageKeyword>(`/api/v1/admin/scenes/${sceneId}/keywords`, { keyword }).then((r) => r.data),
    addSceneMediaKeyword: (mediaId: string, keyword: string) =>
      apiClient.post<SceneImageKeyword>(`/api/v1/admin/scenes/media/${mediaId}/keywords`, { keyword }).then((r) => r.data),
    deleteSceneKeyword: (sceneId: string, keywordId: string) =>
      apiClient.delete(`/api/v1/admin/scenes/${sceneId}/keywords/${keywordId}`).then((r) => r.data),

    getSentenceCategories: () =>
      apiClient.get<{ items: AdminSentenceCategory[] }>("/api/v1/admin/sentence-categories").then((r) => r.data.items),
    createSentenceCategory: (data: { nameEnglish: string; sortOrder?: number; icon?: string }) =>
      apiClient.post<AdminSentenceCategory>("/api/v1/admin/sentence-categories", data).then((r) => r.data),
    updateSentenceCategory: (id: string, data: { nameEnglish?: string; sortOrder?: number; isActive?: boolean; icon?: string }) =>
      apiClient.put<AdminSentenceCategory>(`/api/v1/admin/sentence-categories/${id}`, data).then((r) => r.data),
    deleteSentenceCategory: (id: string) => apiClient.delete(`/api/v1/admin/sentence-categories/${id}`).then((r) => r.data),

    getSentences: (params?: {
      createdFrom?: string;
      createdTo?: string;
      mine?: boolean;
      categoryId?: string;
      search?: string;
      limit?: number;
      offset?: number;
    }) => apiClient.get<AdminSentencesResponse>("/api/v1/admin/sentences", { params }).then((r) => r.data),
    createSentence: (data: AdminSentenceInput) =>
      apiClient.post<AdminSentence | PendingResult>("/api/v1/admin/sentences", data).then((r) => r.data),
    updateSentence: (id: string, data: AdminSentenceUpdate) =>
      apiClient.put<AdminSentence>(`/api/v1/admin/sentences/${id}`, data).then((r) => r.data),
    deleteSentence: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean } | PendingResult>(`/api/v1/admin/sentences/${id}`).then((r) => r.data),
    bulkDeleteSentences: (ids: string[]) =>
      apiClient.post<{ deleted: number }>("/api/v1/admin/sentences/bulk-delete", { ids }).then((r) => r.data),
    permanentlyDeleteSentence: (id: string) =>
      apiClient.delete<{ id: string; deleted: boolean; permanent: true }>(`/api/v1/admin/sentences/${id}/permanent`).then((r) => r.data),
    bulkPermanentlyDeleteSentences: (ids: string[]) =>
      apiClient.post<BulkPermanentDeleteResult>("/api/v1/admin/sentences/bulk-delete-permanent", { ids }).then((r) => r.data),
    bulkEditSentences: (data: BulkEditSentencesInput) =>
      apiClient.post<{ updated: number }>("/api/v1/admin/sentences/bulk-edit", data).then((r) => r.data),
    /** CSV/JSON with one row per sentence: category, english, urdu, persian. A row missing any language is refused (with its row number). */
    bulkUploadSentences: (file: File, createCategories = false) => {
      const form = new FormData();
      form.append("file", file);
      return apiClient
        .post<SentenceImportResult>("/api/v1/admin/sentences/bulk", form, { params: { createCategories } })
        .then((r) => r.data);
    },
    /** The paste counterpart of the file import -- the page splits each pasted line into these four fields. */
    bulkImportSentencesText: (items: SentenceImportItem[], createCategories = false) =>
      apiClient.post<SentenceImportResult>("/api/v1/admin/sentences/bulk-text", { items, createCategories }).then((r) => r.data),

    /* ----------------------------- Volunteers ----------------------------- */
    /** Promotes a contributor to volunteer (enabled: true) or demotes a volunteer back to contributor (enabled: false). */
    setVolunteer: (userId: string, enabled: boolean) =>
      apiClient.post<{ id: string; role: string }>(`/api/v1/admin/users/${userId}/volunteer`, { enabled }).then((r) => r.data),
    listVolunteers: () =>
      apiClient.get<{ items: VolunteerListItem[] }>("/api/v1/admin/volunteers").then((r) => r.data.items),
    setVolunteerAutoApprove: (id: string, enabled: boolean) =>
      apiClient
        .post<{ id: string; autoApproveVolunteer: boolean }>(`/api/v1/admin/volunteers/${id}/auto-approve`, { enabled })
        .then((r) => r.data),
    getVolunteerActivity: (id: string) =>
      apiClient.get<VolunteerActivity>(`/api/v1/admin/volunteers/${id}/activity`).then((r) => r.data),
    getPendingChanges: (params?: { volunteerId?: string; targetType?: PendingTargetType; status?: PendingStatus; limit?: number; offset?: number }) =>
      apiClient.get<{ items: PendingChange[] }>("/api/v1/admin/pending-changes", { params }).then((r) => r.data.items),
    approvePendingChange: (id: string) =>
      apiClient
        .post<{ id: string; status: "approved"; resultResourceId: string | null }>(`/api/v1/admin/pending-changes/${id}/approve`)
        .then((r) => r.data),
    rejectPendingChange: (id: string, reason?: string) =>
      apiClient
        .post<{ id: string; status: "rejected" }>(`/api/v1/admin/pending-changes/${id}/reject`, { reason })
        .then((r) => r.data),
    bulkApprovePendingChanges: (ids: string[]) =>
      apiClient
        .post<{ approved: number; errors: { id: string; message?: string }[] }>("/api/v1/admin/pending-changes/bulk-approve", { ids })
        .then((r) => r.data),
    bulkRejectPendingChanges: (ids: string[], reason?: string) =>
      apiClient
        .post<{ rejected: number; errors: { id: string; message?: string }[] }>("/api/v1/admin/pending-changes/bulk-reject", { ids, reason })
        .then((r) => r.data),
  },

  publishing: {
    getConcepts: (params?: PublishingQueryParams) =>
      apiClient
        .get<PublishingListResponse<PublishingConceptItem>>("/api/v1/admin/publishing/concepts", { params: flattenPublishingParams(params) })
        .then((r) => r.data),
    getConceptRecordings: (conceptId: string) =>
      apiClient
        .get<{ items: PublishableRecording[] }>(`/api/v1/admin/publishing/concepts/${conceptId}/recordings`)
        .then((r) => r.data.items),
    // `text` (optional) publishes with the admin's Native/Roman/IPA instead of the contributor's own.
    publishRecording: (conceptId: string, recordingId: string, text?: PublishedText) =>
      apiClient.put(`/api/v1/admin/publishing/concepts/${conceptId}/recordings/${recordingId}`, text),
    unpublishRecording: (conceptId: string, recordingId: string) =>
      apiClient.delete(`/api/v1/admin/publishing/concepts/${conceptId}/recordings/${recordingId}`),
    // Edits the exported text of an already-published recording; reset returns it to the contributor's own text.
    setRecordingText: (conceptId: string, recordingId: string, text: PublishedText) =>
      apiClient.put(`/api/v1/admin/publishing/concepts/${conceptId}/recordings/${recordingId}/text`, text),
    resetRecordingText: (conceptId: string, recordingId: string) =>
      apiClient.delete(`/api/v1/admin/publishing/concepts/${conceptId}/recordings/${recordingId}/text`),
    // Withdraws the whole concept from the public dictionary at once.
    unpublishAllRecordings: (conceptId: string) => apiClient.delete(`/api/v1/admin/publishing/concepts/${conceptId}/recordings`),
    // Applies to every id in recordingIds at once -- pass one for a single
    // recording, several for mass assignment across a multi-select.
    setRecordingsGrammar: (conceptId: string, recordingIds: string[], grammar: Partial<RecordingGrammar>) =>
      apiClient.put(`/api/v1/admin/publishing/concepts/${conceptId}/recordings/grammar`, { recordingIds, ...grammar }),

    getSentences: (params?: PublishingQueryParams) =>
      apiClient
        .get<PublishingListResponse<PublishingSentenceItem>>("/api/v1/admin/publishing/sentences", { params: flattenPublishingParams(params) })
        .then((r) => r.data),
    getSentenceTranslations: (sentenceId: string) =>
      apiClient
        .get<{ items: PublishableRecording[] }>(`/api/v1/admin/publishing/sentences/${sentenceId}/translations`)
        .then((r) => r.data.items),
    publishTranslation: (sentenceId: string, translationId: string, text?: PublishedText) =>
      apiClient.put(`/api/v1/admin/publishing/sentences/${sentenceId}/translations/${translationId}`, text),
    unpublishTranslation: (sentenceId: string, translationId: string) =>
      apiClient.delete(`/api/v1/admin/publishing/sentences/${sentenceId}/translations/${translationId}`),
    setTranslationText: (sentenceId: string, translationId: string, text: PublishedText) =>
      apiClient.put(`/api/v1/admin/publishing/sentences/${sentenceId}/translations/${translationId}/text`, text),
    resetTranslationText: (sentenceId: string, translationId: string) =>
      apiClient.delete(`/api/v1/admin/publishing/sentences/${sentenceId}/translations/${translationId}/text`),
    // Withdraws the whole sentence from the public language-learning feed at once.
    unpublishAllTranslations: (sentenceId: string) => apiClient.delete(`/api/v1/admin/publishing/sentences/${sentenceId}/translations`),
  },

  superadmin: {
    getGamificationConfig: () => apiClient.get<GamificationConfigRow[]>("/api/v1/superadmin/gamification").then((r) => r.data),
    updateGamificationConfig: (key: string, value: number) =>
      apiClient.put<GamificationConfigRow>(`/api/v1/superadmin/gamification/${key}`, { value }).then((r) => r.data),

    getFeatureFlags: () => apiClient.get<FeatureFlag[]>("/api/v1/superadmin/feature-flags").then((r) => r.data),
    updateFeatureFlag: (key: string, isEnabled: boolean) =>
      apiClient.put<FeatureFlag>(`/api/v1/superadmin/feature-flags/${key}`, { isEnabled }).then((r) => r.data),

    getAuditLogs: (params?: { action?: string; resource_type?: string; search?: string; limit?: number; offset?: number }) =>
      apiClient.get<AuditLogsResponse>("/api/v1/superadmin/audit-logs", { params }).then((r) => r.data),
  },
};
