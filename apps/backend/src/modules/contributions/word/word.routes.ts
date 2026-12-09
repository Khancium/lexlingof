import type { FastifyInstance } from "fastify";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "../../../db/index.js";
import { categories, conceptMedia, concepts, wordRecordings } from "../../../db/schema.js";
import { blockIfRestricted, requireOnboarded, verifyToken } from "../../../middleware/auth.js";
import { assertOwnsAudioFile } from "../../../services/audio-file.service.js";
import { requireModule } from "../../../services/feature-flags.service.js";
import { HttpError } from "../../../utils/http-error.js";
import { getRecordedSynonyms, submitWordRecording } from "./word.service.js";

const MAX_RECORDINGS_PER_CONCEPT = 3; // one per synonym slot -- no take limit, so this is the only cap left

const nextConceptQuerySchema = z.object({ categoryId: z.string().uuid().optional() });
const conceptIdParamSchema = z.object({ conceptId: z.string().uuid() });

const submitSchema = z.object({
  audioFileId: z.string().uuid(),
  conceptId: z.string().uuid(),
  languageId: z.string().uuid(),
  dialectId: z.string().uuid().optional(),
  nativeWord: z.string().max(200).optional(),
  romanization: z.string().optional(),
  ipa: z.string().optional(),
  synonymIndex: z.number().int().min(1).max(3),
  durationMs: z.number().int().min(1).max(10000), // FIRST enforcement layer
  deviceId: z.string().optional(),
  appVersion: z.string().optional(),
  clientType: z.string().optional(),
});

export default async function wordRoutes(fastify: FastifyInstance) {
  fastify.get("/concepts/next", { preHandler: [verifyToken, requireModule(1)] }, async (request) => {
    const { categoryId } = nextConceptQuerySchema.parse(request.query);
    const userId = request.user!.id;

    const conceptConditions = [
      eq(concepts.isActive, true),
      isNull(concepts.deletedAt),
      sql`exists (select 1 from concept_media where concept_media.concept_id = concepts.id)`,
    ];
    if (categoryId) {
      conceptConditions.push(eq(concepts.categoryId, categoryId));
    }

    // conceptRows and recordingCounts are independent (both needed before
    // "next concept" can be picked) -- fetched concurrently.
    const [conceptRows, recordingCounts] = await Promise.all([
      db
        .select({
          id: concepts.id,
          slug: concepts.slug,
          labelEnglish: concepts.labelEnglish,
          description: concepts.description,
          categoryId: categories.id,
          categoryName: categories.nameEnglish,
          categorySlug: categories.slug,
        })
        .from(concepts)
        .innerJoin(categories, eq(categories.id, concepts.categoryId))
        .where(and(...conceptConditions))
        .orderBy(concepts.sortOrder),
      db
        .select({ conceptId: wordRecordings.conceptId, total: sql<number>`count(*)`.mapWith(Number) })
        .from(wordRecordings)
        .where(and(eq(wordRecordings.userId, userId), isNull(wordRecordings.deletedAt)))
        .groupBy(wordRecordings.conceptId),
    ]);

    if (conceptRows.length === 0) {
      throw new HttpError(404, "NO_CONCEPTS_AVAILABLE", "No concepts match the given filters");
    }

    const countByConcept = new Map(recordingCounts.map((r) => [r.conceptId, r.total]));

    const nextConcept = conceptRows.find((c) => (countByConcept.get(c.id) ?? 0) < MAX_RECORDINGS_PER_CONCEPT);
    if (!nextConcept) {
      throw new HttpError(404, "NO_CONCEPTS_AVAILABLE", "You have completed every available concept");
    }

    // media and recordedSynonyms are independent of each other -- fetched concurrently.
    const [[media], recordedSynonyms] = await Promise.all([
      db
        .select({ publicUrl: conceptMedia.publicUrl })
        .from(conceptMedia)
        .where(and(eq(conceptMedia.conceptId, nextConcept.id), eq(conceptMedia.isPrimary, true)))
        .limit(1),
      getRecordedSynonyms(userId, nextConcept.id),
    ]);

    return {
      concept: {
        id: nextConcept.id,
        slug: nextConcept.slug,
        labelEnglish: nextConcept.labelEnglish,
        description: nextConcept.description,
      },
      category: { id: nextConcept.categoryId, name: nextConcept.categoryName, slug: nextConcept.categorySlug },
      publicUrl: media?.publicUrl ?? null,
      recordedSynonyms,
    };
  });

  fastify.get("/contributions/word/:conceptId/limits", { preHandler: [verifyToken, requireModule(1)] }, async (request) => {
    const { conceptId } = conceptIdParamSchema.parse(request.params);
    return getRecordedSynonyms(request.user!.id, conceptId);
  });

  // The legacy direct-submit path (mobile still uses it). It used to skip
  // blockIfRestricted and trust whatever audioFileId the client sent.
  fastify.post("/contributions/word", { preHandler: [verifyToken, requireModule(1), blockIfRestricted, requireOnboarded] }, async (request, reply) => {
    const body = submitSchema.parse(request.body);
    await assertOwnsAudioFile(request.user!.id, body.audioFileId, "WORD");

    // A confirmed audioFileId could otherwise be POSTed again to any number
    // of OTHER concepts/synonym slots, each one a fresh word_recordings row
    // paying points with no real recording behind it beyond the first. The
    // one legitimate case where this audioFileId is already attached -- the
    // SAME user resubmitting to the SAME concept+synonym slot they already
    // recorded (a retake) -- is allowed through untouched, since that's
    // exactly what submitWordRecording's own override path handles.
    const [existingUse] = await db
      .select({ userId: wordRecordings.userId, conceptId: wordRecordings.conceptId, synonymIndex: wordRecordings.synonymIndex })
      .from(wordRecordings)
      .where(eq(wordRecordings.audioFileId, body.audioFileId))
      .limit(1);
    if (
      existingUse &&
      (existingUse.userId !== request.user!.id || existingUse.conceptId !== body.conceptId || existingUse.synonymIndex !== body.synonymIndex)
    ) {
      throw new HttpError(409, "AUDIO_ALREADY_USED", "That audio file has already been submitted");
    }

    const result = await submitWordRecording(request.user!.id, body);
    reply.code(201).send(result);
  });
}
