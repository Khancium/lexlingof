"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { api, getErrorMessage } from "@/lib/api";
import { useContributorLanguage } from "@/lib/useContributorLanguage";
import AudioRecorder from "@/components/audio-recorder";

const RECORDING_TYPES = ["conversation", "story", "interview", "speech", "song", "proverb", "poetry", "word", "other"] as const;
const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024;
const MAX_PHOTO_SIZE_BYTES = 10 * 1024 * 1024;

// <audio>.duration is Infinity for a lot of MediaRecorder-produced webm
// files (Chromium can't read a duration from the container header), so a
// plain onloadedmetadata read raises "duration must be positive" downstream.
// Seeking to a huge time forces the browser to scan the file and resolve
// the real duration -- the standard workaround for this Chromium bug. Only
// needed for a file picked from disk -- a direct recording already knows
// its own duration from AudioRecorder's own timer.
function getAudioFileDurationMs(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const el = new Audio();
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration)) {
        resolve(el.duration * 1000);
        URL.revokeObjectURL(url);
        return;
      }
      el.currentTime = 1e101;
      el.ontimeupdate = () => {
        el.ontimeupdate = null;
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(el.duration) ? el.duration * 1000 : 0);
      };
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to read audio file"));
    };
    el.src = url;
  });
}

export default function AudioUploadPage() {
  const { languageId, dialectId, isLoading: languageLoading } = useContributorLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [inputMode, setInputMode] = useState<"upload" | "record">("upload");
  const [isDragging, setIsDragging] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  // Set only when `file` came from AudioRecorder, which already knows its
  // exact duration -- skips re-deriving it from the blob (see the Chromium
  // workaround above, which a recorded webm needs but we don't have to pay
  // for twice).
  const [recordedDurationMs, setRecordedDurationMs] = useState<number | null>(null);

  const [photo, setPhoto] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [recordingType, setRecordingType] = useState<(typeof RECORDING_TYPES)[number]>("conversation");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [recordedAt, setRecordedAt] = useState("");

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [nativeText, setNativeText] = useState("");
  const [romanization, setRomanization] = useState("");
  const [ipa, setIpa] = useState("");
  const [englishTranslation, setEnglishTranslation] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  function handleFileSelected(selected: File | undefined | null) {
    if (!selected) return;
    setSubmitError(null);
    setJustSubmitted(false);
    if (selected.size > MAX_FILE_SIZE_BYTES) {
      setSubmitError("File exceeds the 100MB limit");
      return;
    }
    setRecordedDurationMs(null);
    setFile(selected);
  }

  function handleRecordingComplete(recordedFile: File, durationMs: number) {
    setSubmitError(null);
    setJustSubmitted(false);
    setRecordedDurationMs(durationMs);
    setFile(recordedFile);
  }

  function handlePhotoSelected(selected: File | undefined | null) {
    if (!selected) return;
    setPhotoError(null);
    if (!selected.type.startsWith("image/")) {
      setPhotoError("That doesn't look like an image file");
      return;
    }
    if (selected.size > MAX_PHOTO_SIZE_BYTES) {
      setPhotoError("Photo exceeds the 10MB limit");
      return;
    }
    setPhoto(selected);
  }

  async function handleSubmit() {
    if (!file || !languageId) return;
    setIsSubmitting(true);
    setSubmitError(null);
    setJustSubmitted(false);
    try {
      const durationMs = recordedDurationMs ?? (await getAudioFileDurationMs(file));

      // A single request hands the audio (+ optional photo) + fields to the
      // backend's buffer, which acks immediately and finishes the storage
      // upload(s) + DB writes (submit, transcription) in the background.
      await api.buffer.submitAudioUpload(
        {
          languageId,
          dialectId: dialectId ?? undefined,
          title: title.trim() || undefined,
          description: description.trim() || undefined,
          recordingType,
          location: location.trim() || undefined,
          recordedAt: recordedAt || undefined,
          durationMs: Math.round(durationMs),
          transcription:
            nativeText.trim() || romanization.trim() || ipa.trim() || englishTranslation.trim()
              ? {
                  nativeText: nativeText.trim() || undefined,
                  romanization: romanization.trim() || undefined,
                  ipa: ipa.trim() || undefined,
                  englishTranslation: englishTranslation.trim() || undefined,
                }
              : undefined,
        },
        file,
        photo ?? undefined,
      );

      setFile(null);
      setRecordedDurationMs(null);
      setPhoto(null);
      setTitle("");
      setDescription("");
      setLocation("");
      setRecordedAt("");
      setNativeText("");
      setRomanization("");
      setIpa("");
      setEnglishTranslation("");
      setDetailsOpen(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (photoInputRef.current) photoInputRef.current.value = "";
      setJustSubmitted(true);
    } catch (err) {
      setSubmitError(getErrorMessage(err, "Failed to upload audio"));
    } finally {
      setIsSubmitting(false);
    }
  }

  const canSubmit = !!file && !!languageId && !isSubmitting;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <Link
          href="/contribute"
          className="btn-duo btn-duo-secondary shrink-0 bg-surface-card px-3 py-1.5 text-xs font-medium text-ink hover:bg-border"
        >
          <span className="sm:hidden">← Back</span>
            <span className="hidden sm:inline">← Back to Contribute</span>
        </Link>
        <h1 className="sm:min-w-0 sm:flex-1 sm:truncate text-2xl font-bold text-ink">Upload Audio</h1>
      </div>

      <div className="flex gap-2 rounded-full bg-surface-card p-1 ring-1 ring-border">
        <button
          type="button"
          onClick={() => setInputMode("upload")}
          className={`flex-1 rounded-full py-2 text-sm font-semibold transition ${
            inputMode === "upload" ? "bg-brand text-ink-inverted" : "text-ink-muted hover:text-ink"
          }`}
        >
          Upload a file
        </button>
        <button
          type="button"
          onClick={() => setInputMode("record")}
          className={`flex-1 rounded-full py-2 text-sm font-semibold transition ${
            inputMode === "record" ? "bg-brand text-ink-inverted" : "text-ink-muted hover:text-ink"
          }`}
        >
          Record directly
        </button>
      </div>

      {file ? (
        <p className="text-center text-sm font-semibold text-emerald-600">
          ✓ {recordedDurationMs !== null ? `Recording ready (${(recordedDurationMs / 1000).toFixed(1)}s)` : file.name} queued
        </p>
      ) : null}

      {inputMode === "upload" ? (
        <>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              handleFileSelected(e.dataTransfer.files[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed py-12 text-center transition ${
              isDragging ? "border-brand bg-brand-light" : "border-border"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => handleFileSelected(e.target.files?.[0])}
            />
            <p className="text-ink">{file && recordedDurationMs === null ? file.name : "Drag and drop an audio file, or click to select"}</p>
            {file && recordedDurationMs === null ? (
              <p className="mt-1 text-sm text-ink-muted">{(file.size / (1024 * 1024)).toFixed(2)} MB</p>
            ) : null}
          </div>
          <p className="text-center text-xs text-ink-muted">Maximum file size: 100MB</p>
        </>
      ) : (
        <div className="card-duo flex flex-col items-center gap-2 rounded-2xl bg-surface py-5 shadow-sm">
          {/* No maxDurationMs -- Module 2 recordings carry no duration limit, same as an uploaded file. */}
          <AudioRecorder
            key={inputMode}
            onRecordingComplete={(recordedFile, durationMs) => handleRecordingComplete(recordedFile, durationMs)}
            onError={(message) => setSubmitError(message)}
          />
        </div>
      )}

      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title (optional)"
        className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
      />

      <select
        value={recordingType}
        onChange={(e) => setRecordingType(e.target.value as (typeof RECORDING_TYPES)[number])}
        className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink ring-1 ring-border"
      >
        {RECORDING_TYPES.map((t) => (
          <option key={t} value={t} className="capitalize">
            {t}
          </option>
        ))}
      </select>

      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Description"
        rows={3}
        className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
      />

      {/* Location + date together in one compact row instead of two separate full-width blocks. */}
      <div className="flex items-center gap-2 rounded-lg bg-surface-card px-3 py-2 ring-1 ring-border focus-within:ring-2 focus-within:ring-brand">
        <input
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="Location"
          className="min-w-0 flex-1 bg-transparent px-1 py-1 text-sm text-ink placeholder:text-gray-400 focus:outline-none"
        />
        <div className="h-5 w-px shrink-0 bg-border" />
        <input
          type="date"
          value={recordedAt}
          onChange={(e) => setRecordedAt(e.target.value)}
          className="shrink-0 bg-transparent px-1 py-1 text-sm text-ink focus:outline-none"
        />
      </div>

      <div className="flex items-center gap-3 rounded-lg bg-surface-card px-4 py-3 ring-1 ring-border">
        <label className="cursor-pointer text-sm font-semibold text-brand hover:underline">
          {photo ? "Change photo" : "Add a photo (optional)"}
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => handlePhotoSelected(e.target.files?.[0])}
          />
        </label>
        {photo ? (
          <>
            <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">{photo.name}</span>
            <button
              type="button"
              onClick={() => {
                setPhoto(null);
                if (photoInputRef.current) photoInputRef.current.value = "";
              }}
              className="text-xs font-semibold text-danger-dark hover:underline"
            >
              Remove
            </button>
          </>
        ) : null}
      </div>
      {photoError ? <p className="text-sm text-red-600">{photoError}</p> : null}

      <div className="overflow-hidden rounded-2xl bg-surface shadow-sm">
        <button
          type="button"
          onClick={() => setDetailsOpen((v) => !v)}
          className="flex w-full items-center justify-between px-5 py-4 text-left"
        >
          <span className="font-medium text-ink">Add transcription &amp; translation (optional)</span>
          <span className={`text-ink-muted transition-transform ${detailsOpen ? "rotate-180" : ""}`}>▾</span>
        </button>
        {detailsOpen && (
          <div className="space-y-3 px-5 pb-5">
            <textarea
              value={nativeText}
              onChange={(e) => setNativeText(e.target.value)}
              placeholder="Native-script transcription"
              rows={3}
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
            <input
              value={romanization}
              onChange={(e) => setRomanization(e.target.value)}
              placeholder="Romanization"
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
            <input
              value={ipa}
              onChange={(e) => setIpa(e.target.value)}
              placeholder="IPA"
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
            <textarea
              value={englishTranslation}
              onChange={(e) => setEnglishTranslation(e.target.value)}
              placeholder="English translation"
              rows={3}
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
          </div>
        )}
      </div>

      {!languageId && !languageLoading ? (
        <p className="text-center text-red-600">
          Your language isn&apos;t set yet.{" "}
          <Link href="/onboarding" className="font-semibold underline">
            Complete your profile
          </Link>{" "}
          before contributing.
        </p>
      ) : null}
      {submitError ? <p className="text-center text-red-600">{submitError}</p> : null}
      {justSubmitted && !submitError ? <p className="text-center font-semibold text-emerald-600">✓ Audio submitted</p> : null}

      <button
        onClick={handleSubmit}
        disabled={!canSubmit}
        className="btn-duo w-full bg-accent py-3 font-semibold text-ink-inverted transition hover:opacity-90 disabled:opacity-50"
      >
        {isSubmitting ? "Submitting..." : "Submit"}
      </button>
    </div>
  );
}
