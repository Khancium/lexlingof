import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { db } from "../../../db/index.js";
import { concepts, pendingSubmissions, scenes, sentences } from "../../../db/schema.js";
import { blockIfRestricted, requireOnboarded, verifyToken } from "../../../middleware/auth.js";
import { DEFAULT_MAX_FILE_SIZE_BYTES, WORD_MAX_FILE_SIZE_BYTES } from "../../../services/audio-file.service.js";
import { requireModule } from "../../../services/feature-flags.service.js";
import { HttpError } from "../../../utils/http-error.js";
import { enqueueSubmission } from "../../../services/submission-buffer.service.js";
import { MAX_SEGMENTS_PER_UPLOAD, maxSegmentEndMs, maxSegmentsFor } from "../audio/audio-upload.service.js";

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .optional();

const wordMetaSchema = z.object({
  conceptId: z.string().uuid(),
  languageId: z.string().uuid(),
  dialectId: z.string().uuid().optional(),
  nativeWord: z.string().max(200).optional(),
  romanization: z.string().optional(),
  ipa: z.string().optional(),
  synonymIndex: z.number().int().min(1).max(3),
  durationMs: z.number().int().min(1).max(10000),
  deviceId: z.string().optional(),
  appVersion: z.string().optional(),
  clientType: z.string().optional(),
});

const translationMetaSchema = z.object({
  sentenceId: z.string().uuid(),
  languageId: z.string().uuid(),
  dialectId: z.string().uuid().optional(),
  nativeText: z.string().min(1).optional(),
  romanization: z.string().optional(),
  ipa: z.string().optional(),
  durationMs: z.number().int().min(1),
  deviceId: z.string().optional(),
  appVersion: z.string().optional(),
  clientType: z.string().optional(),
});

const audioUploadMetaSchema = z.object({
  languageId: z.string().uuid(),
  dialectId: z.string().uuid().optional(),
  title: z.string().max(300).optional(),
  description: z.string().optional(),
  recordingType: z.string().min(1),
  location: z.string().optional(),
  recordedAt: dateStringSchema,
  durationMs: z.number().int().min(1),
  deviceId: z.string().optional(),
  appVersion: z.string().optional(),
  clientType: z.string().optional(),
  transcription: z
    .object({
      nativeText: z.string().optional(),
      romanization: z.string().optional(),
      ipa: z.string().optional(),
      englishTranslation: z.string().optional(),
    })
    .optional(),
  segments: z
    .array(
      z
        .object({
          startMs: z.number().int().min(0),
          endMs: z.number().int().min(0),
          nativeText: z.string().optional(),
          romanization: z.string().optional(),
          ipa: z.string().optional(),
          speakerLabel: z.string().optional(),
        })
        .refine((s) => s.endMs > s.startMs, { message: "endMs must be greater than startMs" }),
    )
    .max(MAX_SEGMENTS_PER_UPLOAD)
    .optional(),
});

const sceneMetaSchema = z.object({
  sceneId: z.string().uuid(),
  languageId: z.string().uuid(),
  dialectId: z.string().uuid().optional(),
  durationMs: z.number().int().min(1),
  deviceId: z.string().optional(),
  appVersion: z.string().optional(),
  clientType: z.string().optional(),
});

// Module 2's optional photo attachment -- same reference-photo treatment as
// a suggestion's attached image (see storageService.uploadAudioUploadImage),
// not a corpus asset, so a modest cap is plenty.
const MAX_PHOTO_FILE_BYTES = 10 * 1024 * 1024;

async function readMultipartSubmission(
  request: FastifyRequest,
  maxAudioBytes: number,
  options: { photoFieldname?: string } = {},
): Promise<{
  meta: unknown;
  audio: { buffer: Buffer; mimetype: string; filename: string };
  photo: { buffer: Buffer; mimetype: string; filename: string } | null;
}> {
  // request.file() only sees fields that arrived BEFORE the file part in the
  // stream -- if a client ever sends "file" before "meta" (field order is
  // caller-controlled, not guaranteed), file.fields.meta would silently be
  // undefined and this would 400 with MISSING_META even though meta was
  // sent. Iterating every part instead works regardless of order.
  //
  // maxAudioBytes stops busboy's stream at the CALLING route's own real limit
  // (WORD_MAX_FILE_SIZE_BYTES -- about 500KB -- for /word, the much larger
  // DEFAULT_MAX_FILE_SIZE_BYTES for the other three) instead of reading every
  // submission fully into memory, and then into a pending_submissions row, up
  // to the shared global 110MB cap (index.ts) -- the real per-module limit
  // used to be enforced only later, in the background worker's call to
  // storeAudioBuffer, by which point an oversized WORD upload had already
  // been fully buffered and wasn't checked against its real ~500KB cap at all
  // until long after accepting it.
  let audio: { buffer: Buffer; mimetype: string; filename: string } | undefined;
  let photo: { buffer: Buffer; mimetype: string; filename: string } | undefined;
  let metaValue: string | undefined;
  const photoFieldname = options.photoFieldname ?? "photo";

  // A single fileSize limit applies to every file part in the request (busboy has no
  // per-field limit) -- set to the larger audio cap, with the photo's own, smaller cap
  // enforced below once its size is known.
  for await (const part of request.parts({ limits: { fileSize: maxAudioBytes + 1 } })) {
    if (part.type === "file" && part.fieldname === photoFieldname) {
      photo = { buffer: await part.toBuffer(), mimetype: part.mimetype, filename: part.filename };
    } else if (part.type === "file") {
      audio = { buffer: await part.toBuffer(), mimetype: part.mimetype, filename: part.filename };
    } else if (part.fieldname === "meta") {
      metaValue = part.value as string;
    }
  }

  if (!audio) {
    throw new HttpError(400, "MISSING_FILE", "An audio file is required");
  }
  if (!metaValue) {
    throw new HttpError(400, "MISSING_META", "A 'meta' field containing the submission JSON is required");
  }
  if (photo && photo.buffer.byteLength > MAX_PHOTO_FILE_BYTES) {
    throw new HttpError(400, "FILE_TOO_LARGE", `Photo exceeds the ${MAX_PHOTO_FILE_BYTES} byte limit`);
  }

  let meta: unknown;
  try {
    meta = JSON.parse(metaValue);
  } catch {
    throw new HttpError(400, "INVALID_META", "meta must be valid JSON");
  }

  return { meta, audio, photo: photo ?? null };
}

export default async function bufferRoutes(fastify: FastifyInstance) {
  fastify.post("/word", { preHandler: [verifyToken, requireModule(1), blockIfRestricted, requireOnboarded] }, async (request, reply) => {
    const { meta, audio } = await readMultipartSubmission(request, WORD_MAX_FILE_SIZE_BYTES);
    const { durationMs, ...payload } = wordMetaSchema.parse(meta);

    const { id } = await enqueueSubmission({
      userId: request.user!.id,
      moduleType: "WORD",
      payload,
      audio: { buffer: audio.buffer, mimeType: audio.mimetype, filename: audio.filename, durationMs },
    });

    reply.code(202).send({ bufferId: id, status: "pending" });
  });

  fastify.post("/translation", { preHandler: [verifyToken, requireModule(3), blockIfRestricted, requireOnboarded] }, async (request, reply) => {
    const { meta, audio } = await readMultipartSubmission(request, DEFAULT_MAX_FILE_SIZE_BYTES);
    const { durationMs, ...payload } = translationMetaSchema.parse(meta);

    // Refuse a sentence that no longer exists (or is hidden) NOW. Without this a stale page -- e.g. one left open
    // across the sentence purge -- got "accepted" here and the recording then failed in the background.
    const [sentence] = await db
      .select({ id: sentences.id })
      .from(sentences)
      .where(and(eq(sentences.id, payload.sentenceId), eq(sentences.isActive, true), isNull(sentences.deletedAt)))
      .limit(1);
    if (!sentence) throw new HttpError(404, "NOT_FOUND", "That sentence no longer exists -- pick another one");

    const { id } = await enqueueSubmission({
      userId: request.user!.id,
      moduleType: "TRANSLATION",
      payload,
      audio: { buffer: audio.buffer, mimeType: audio.mimetype, filename: audio.filename, durationMs },
    });

    reply.code(202).send({ bufferId: id, status: "pending" });
  });

  fastify.post("/audio-upload", { preHandler: [verifyToken, requireModule(2), blockIfRestricted, requireOnboarded] }, async (request, reply) => {
    const { meta, audio, photo } = await readMultipartSubmission(request, DEFAULT_MAX_FILE_SIZE_BYTES);
    const { durationMs, ...payload } = audioUploadMetaSchema.parse(meta);

    // Refuse an unreasonable segment list now, with a message the contributor can act on -- the
    // same limits addSegment enforces later would otherwise fail the submission in the background,
    // after the audio was already accepted. See maxSegmentsFor in audio-upload.service.ts.
    const segmentCount = payload.segments?.length ?? 0;
    const segmentLimit = maxSegmentsFor(durationMs);
    if (segmentCount > segmentLimit) {
      throw new HttpError(
        400,
        "TOO_MANY_SEGMENTS",
        `A recording of this length can have at most ${segmentLimit} time-coded segments (you added ${segmentCount}).`,
      );
    }
    const latestEnd = maxSegmentEndMs(durationMs);
    if (latestEnd !== null && payload.segments?.some((seg) => seg.endMs > latestEnd)) {
      throw new HttpError(400, "SEGMENT_OUT_OF_RANGE", "A segment ends after the end of the recording -- check its end time.");
    }

    const { id } = await enqueueSubmission({
      userId: request.user!.id,
      moduleType: "TRANSCRIPTION",
      payload,
      audio: { buffer: audio.buffer, mimeType: audio.mimetype, filename: audio.filename, durationMs },
      photo: photo ? { buffer: photo.buffer, mimeType: photo.mimetype, filename: photo.filename } : null,
    });

    reply.code(202).send({ bufferId: id, status: "pending" });
  });

  fastify.post("/scene", { preHandler: [verifyToken, requireModule(4), blockIfRestricted, requireOnboarded] }, async (request, reply) => {
    const { meta, audio } = await readMultipartSubmission(request, DEFAULT_MAX_FILE_SIZE_BYTES);
    const { durationMs, ...payload } = sceneMetaSchema.parse(meta);

    const { id } = await enqueueSubmission({
      userId: request.user!.id,
      moduleType: "SCENE",
      payload,
      audio: { buffer: audio.buffer, mimeType: audio.mimetype, filename: audio.filename, durationMs },
    });

    reply.code(202).send({ bufferId: id, status: "pending" });
  });

  // Everything the user hasn't seen resolve into a normal contribution yet --
  // "done" rows are deliberately excluded since by then the real contribution
  // already shows up through the regular My Contributions list.
  fastify.get("/mine", { preHandler: verifyToken }, async (request) => {
    const rows = await db
      .select({
        id: pendingSubmissions.id,
        moduleType: pendingSubmissions.moduleType,
        status: pendingSubmissions.status,
        errorMessage: pendingSubmissions.errorMessage,
        createdAt: pendingSubmissions.createdAt,
        payload: pendingSubmissions.payload,
      })
      .from(pendingSubmissions)
      .where(
        and(
          eq(pendingSubmissions.userId, request.user!.id),
          inArray(pendingSubmissions.status, ["pending", "processing", "failed"]),
        ),
      )
      .orderBy(desc(pendingSubmissions.createdAt))
      .limit(1000);

    // A failed row's payload carries the id of the exact word/sentence/scene
    // that submission was for -- resolved here into a human label (and, for
    // WORD/TRANSLATION/SCENE, a deep-link id) so the frontend's "Submit
    // Again" can jump straight to that object instead of the user having to
    // hunt for it again. TRANSCRIPTION has no pre-existing target object
    // (it's a fresh upload), so it's labeled from its own payload directly.
    const conceptIds = rows.flatMap((r) => (r.moduleType === "WORD" ? [(r.payload as { conceptId?: string }).conceptId] : [])).filter((id): id is string => !!id);
    const sentenceIds = rows.flatMap((r) => (r.moduleType === "TRANSLATION" ? [(r.payload as { sentenceId?: string }).sentenceId] : [])).filter((id): id is string => !!id);
    const sceneIds = rows.flatMap((r) => (r.moduleType === "SCENE" ? [(r.payload as { sceneId?: string }).sceneId] : [])).filter((id): id is string => !!id);

    const [conceptRows, sentenceRows, sceneRows] = await Promise.all([
      conceptIds.length ? db.select({ id: concepts.id, labelEnglish: concepts.labelEnglish }).from(concepts).where(inArray(concepts.id, conceptIds)) : [],
      sentenceIds.length ? db.select({ id: sentences.id, englishText: sentences.englishText }).from(sentences).where(inArray(sentences.id, sentenceIds)) : [],
      sceneIds.length ? db.select({ id: scenes.id, title: scenes.title }).from(scenes).where(inArray(scenes.id, sceneIds)) : [],
    ]);
    const conceptById = new Map(conceptRows.map((c) => [c.id, c]));
    const sentenceById = new Map(sentenceRows.map((s) => [s.id, s]));
    const sceneById = new Map(sceneRows.map((s) => [s.id, s]));

    const items = rows.map(({ payload, ...row }) => {
      const p = payload as Record<string, unknown>;
      let target: { id: string | null; label: string; synonymIndex?: number } | null = null;

      if (row.moduleType === "WORD") {
        const conceptId = p.conceptId as string | undefined;
        target = {
          id: conceptId ?? null,
          label: (conceptId && conceptById.get(conceptId)?.labelEnglish) || "(object no longer available)",
          synonymIndex: p.synonymIndex as number | undefined,
        };
      } else if (row.moduleType === "TRANSLATION") {
        const sentenceId = p.sentenceId as string | undefined;
        target = {
          id: sentenceId ?? null,
          label: (sentenceId && sentenceById.get(sentenceId)?.englishText) || "(sentence no longer available)",
        };
      } else if (row.moduleType === "SCENE") {
        const sceneId = p.sceneId as string | undefined;
        target = { id: sceneId ?? null, label: (sceneId && sceneById.get(sceneId)?.title) || "(scene no longer available)" };
      } else if (row.moduleType === "TRANSCRIPTION") {
        target = { id: null, label: (p.title as string | undefined)?.trim() || (p.recordingType as string | undefined) || "Audio recording" };
      }

      // pendingSubmissions.errorMessage is the RAW technical failure reason
      // (a DrizzleQueryError's "Failed query: ..." text plus its .cause,
      // including SQL and bound parameters -- see the catch block in
      // submission-buffer.service.ts) kept for server-side debugging, not
      // meant to ever leave the backend. It used to be returned to the
      // owning user as-is; replaced here with the same safe, generic wording
      // the failure notification already uses -- there's nothing the user
      // could usefully do with the raw SQL anyway, since the only recovery
      // this UI offers either way is "Submit Again".
      const errorMessage = row.errorMessage ? "Something went wrong finishing this submission. Please record and submit it again." : null;

      return { ...row, errorMessage, target };
    });

    return { items };
  });
}
