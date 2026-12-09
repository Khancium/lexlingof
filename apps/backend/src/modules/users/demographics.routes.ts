import type { FastifyInstance } from "fastify";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { db } from "../../db/index.js";
import {
  contributorDemographics,
  contributorProfiles,
  languages,
  quarters,
  subTribes,
  tribes,
  users,
  villages,
} from "../../db/schema.js";
import { invalidateOnboardingCache, verifyToken } from "../../middleware/auth.js";
import { HttpError } from "../../utils/http-error.js";
import { EDUCATION_LEVEL_OPTIONS, GENDER_OPTIONS, MOTHER_TONGUE_LANGUAGES } from "./demographics.constants.js";

/* -------------------------------------------------------------------------- */
/*                                   Helpers                                  */
/* -------------------------------------------------------------------------- */

async function getOrCreateTribe(name: string): Promise<string> {
  const [existing] = await db.select({ id: tribes.id }).from(tribes).where(eq(tribes.name, name)).limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(tribes)
    .values({ name })
    .onConflictDoNothing({ target: tribes.name })
    .returning({ id: tribes.id });
  if (created) return created.id;

  const [row] = await db.select({ id: tribes.id }).from(tribes).where(eq(tribes.name, name)).limit(1);
  if (!row) throw new HttpError(500, "TRIBE_LOOKUP_FAILED", "Failed to resolve tribe");
  return row.id;
}

/**
 * `parentSubTribeId` null means a top-level sub-tribe directly under the
 * tribe; a chain (sub-tribe of a sub-tribe, to any depth) is built by
 * calling this once per level, feeding each level's resolved id in as the
 * next level's parentSubTribeId -- see resolveSubTribeChain below.
 */
async function getOrCreateSubTribe(tribeId: string, parentSubTribeId: string | null, name: string): Promise<string> {
  const parentCondition = parentSubTribeId ? eq(subTribes.parentSubTribeId, parentSubTribeId) : isNull(subTribes.parentSubTribeId);

  const [existing] = await db
    .select({ id: subTribes.id })
    .from(subTribes)
    .where(and(eq(subTribes.tribeId, tribeId), parentCondition, eq(subTribes.name, name)))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(subTribes)
    .values({ tribeId, parentSubTribeId, name })
    .onConflictDoNothing({ target: [subTribes.tribeId, subTribes.parentSubTribeId, subTribes.name] })
    .returning({ id: subTribes.id });
  if (created) return created.id;

  const [row] = await db
    .select({ id: subTribes.id })
    .from(subTribes)
    .where(and(eq(subTribes.tribeId, tribeId), parentCondition, eq(subTribes.name, name)))
    .limit(1);
  if (!row) throw new HttpError(500, "SUB_TRIBE_LOOKUP_FAILED", "Failed to resolve sub-tribe");
  return row.id;
}

/** Resolves an ordered root-to-leaf chain of sub-tribe names, creating each level as needed, and returns the leaf's id. */
async function resolveSubTribeChain(tribeId: string, chain: string[]): Promise<string | null> {
  let parentId: string | null = null;
  for (const name of chain) {
    parentId = await getOrCreateSubTribe(tribeId, parentId, name);
  }
  return parentId;
}

async function getOrCreateVillage(country: string, city: string, name: string): Promise<string> {
  const [existing] = await db
    .select({ id: villages.id })
    .from(villages)
    .where(and(eq(villages.country, country), eq(villages.city, city), eq(villages.name, name)))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(villages)
    .values({ country, city, name })
    .onConflictDoNothing({ target: [villages.country, villages.city, villages.name] })
    .returning({ id: villages.id });
  if (created) return created.id;

  const [row] = await db
    .select({ id: villages.id })
    .from(villages)
    .where(and(eq(villages.country, country), eq(villages.city, city), eq(villages.name, name)))
    .limit(1);
  if (!row) throw new HttpError(500, "VILLAGE_LOOKUP_FAILED", "Failed to resolve village");
  return row.id;
}

async function getOrCreateQuarter(villageId: string, name: string): Promise<string> {
  const [existing] = await db
    .select({ id: quarters.id })
    .from(quarters)
    .where(and(eq(quarters.villageId, villageId), eq(quarters.name, name)))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(quarters)
    .values({ villageId, name })
    .onConflictDoNothing({ target: [quarters.villageId, quarters.name] })
    .returning({ id: quarters.id });
  if (created) return created.id;

  const [row] = await db
    .select({ id: quarters.id })
    .from(quarters)
    .where(and(eq(quarters.villageId, villageId), eq(quarters.name, name)))
    .limit(1);
  if (!row) throw new HttpError(500, "QUARTER_LOOKUP_FAILED", "Failed to resolve quarter");
  return row.id;
}

const MINIMUM_SIGNUP_AGE = 14;

/** Age in whole years as of today, from a YYYY-MM-DD date of birth. */
function calculateAge(dateOfBirth: string): number {
  const dob = new Date(dateOfBirth);
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const hasHadBirthdayThisYear =
    now.getUTCMonth() > dob.getUTCMonth() ||
    (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() >= dob.getUTCDate());
  if (!hasHadBirthdayThisYear) age -= 1;
  return age;
}

function slugifyLanguageCode(name: string): string {
  return name
    .toLowerCase()
    .replace(/[()]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

/**
 * The onboarding form's mother-tongue list (MOTHER_TONGUE_LANGUAGES) is
 * mostly minority languages with no existing row in `languages` -- that
 * table only had Pashto/English seeded for contribution content. Creating
 * one here (rather than requiring it pre-seeded) is what lets a
 * contributor's onboarding language selection immediately become their
 * primary contribution language.
 */
async function getOrCreateLanguageByName(name: string): Promise<string> {
  const [existing] = await db
    .select({ id: languages.id })
    .from(languages)
    .where(eq(languages.nameEnglish, name))
    .limit(1);
  if (existing) return existing.id;

  const code = slugifyLanguageCode(name);
  const [created] = await db
    .insert(languages)
    .values({ code, nameEnglish: name, nameNative: name })
    .onConflictDoNothing({ target: languages.code })
    .returning({ id: languages.id });
  if (created) return created.id;

  const [row] = await db.select({ id: languages.id }).from(languages).where(eq(languages.code, code)).limit(1);
  if (!row) throw new HttpError(500, "LANGUAGE_LOOKUP_FAILED", "Failed to resolve language");
  return row.id;
}

/* -------------------------------------------------------------------------- */
/*                                   Schemas                                  */
/* -------------------------------------------------------------------------- */

const villagesQuerySchema = z.object({
  country: z.string().min(1),
  city: z.string().min(1),
});

const tribeIdParamSchema = z.object({ tribeId: z.string().uuid() });
const subTribeIdParamSchema = z.object({ subTribeId: z.string().uuid() });
const villageIdParamSchema = z.object({ villageId: z.string().uuid() });

const submitDemographicsSchema = z.object({
  fullName: z.string().trim().min(1),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateOfBirth must be YYYY-MM-DD")
    .refine((v) => !Number.isNaN(new Date(v).getTime()), "Invalid date of birth")
    .refine((v) => calculateAge(v) <= 120, "Age must be 120 or under")
    .refine((v) => calculateAge(v) >= MINIMUM_SIGNUP_AGE, `You must be at least ${MINIMUM_SIGNUP_AGE} years old to register`),
  gender: z.enum(GENDER_OPTIONS),
  motherTongue: z.enum(MOTHER_TONGUE_LANGUAGES),
  tribe: z.string().trim().min(1).max(100),
  // Ordered root-to-leaf chain -- e.g. ["Yousafzai", "Akozai"] means Akozai
  // is a sub-tribe of Yousafzai. Empty/omitted means no sub-tribe at all.
  // Capped at a depth no real tribal hierarchy approaches: each level is its
  // own get-or-create round trip (resolveSubTribeChain), so an uncapped array
  // let a single request drive an unbounded number of them.
  subTribes: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  country: z.string().trim().min(1).max(100),
  city: z.string().trim().min(1).max(100),
  village: z.string().trim().min(1).max(100),
  quarter: z.string().trim().min(1).max(100).optional(),
  dialect: z.string().trim().min(1).max(100).optional(),
  educationLevel: z.enum(EDUCATION_LEVEL_OPTIONS).optional(),
  profession: z.string().trim().min(1).max(100).optional(),
});

const fillOptionalDemographicsSchema = z.object({
  subTribes: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  quarter: z.string().trim().min(1).max(100).optional(),
  dialect: z.string().trim().min(1).max(100).optional(),
  educationLevel: z.enum(EDUCATION_LEVEL_OPTIONS).optional(),
  profession: z.string().trim().min(1).max(100).optional(),
});

/* -------------------------------------------------------------------------- */
/*                                    Routes                                  */
/* -------------------------------------------------------------------------- */

export default async function demographicsRoutes(fastify: FastifyInstance) {
  fastify.get("/mother-tongues", async () => ({ items: MOTHER_TONGUE_LANGUAGES }));

  fastify.get("/tribes", async () => {
    const rows = await db.select({ id: tribes.id, name: tribes.name }).from(tribes).orderBy(asc(tribes.name));
    return { items: rows };
  });

  // Top-level sub-tribes only (parentSubTribeId is null) -- deeper levels of
  // the chain are fetched one at a time via the route below as each level
  // is picked, since a sub-tribe's children aren't known until it's chosen.
  fastify.get("/tribes/:tribeId/sub-tribes", async (request) => {
    const { tribeId } = tribeIdParamSchema.parse(request.params);
    const rows = await db
      .select({ id: subTribes.id, name: subTribes.name })
      .from(subTribes)
      .where(and(eq(subTribes.tribeId, tribeId), isNull(subTribes.parentSubTribeId)))
      .orderBy(asc(subTribes.name));
    return { items: rows };
  });

  fastify.get("/sub-tribes/:subTribeId/sub-tribes", async (request) => {
    const { subTribeId } = subTribeIdParamSchema.parse(request.params);
    const rows = await db
      .select({ id: subTribes.id, name: subTribes.name })
      .from(subTribes)
      .where(eq(subTribes.parentSubTribeId, subTribeId))
      .orderBy(asc(subTribes.name));
    return { items: rows };
  });

  fastify.get("/villages", async (request) => {
    const { country, city } = villagesQuerySchema.parse(request.query);
    const rows = await db
      .select({ id: villages.id, name: villages.name })
      .from(villages)
      .where(and(eq(villages.country, country), eq(villages.city, city)))
      .orderBy(asc(villages.name));
    return { items: rows };
  });

  fastify.get("/villages/:villageId/quarters", async (request) => {
    const { villageId } = villageIdParamSchema.parse(request.params);
    const rows = await db
      .select({ id: quarters.id, name: quarters.name })
      .from(quarters)
      .where(eq(quarters.villageId, villageId))
      .orderBy(asc(quarters.name));
    return { items: rows };
  });

  fastify.get("/me/demographics", { preHandler: verifyToken }, async (request) => {
    const [row] = await db
      .select({
        fullName: contributorDemographics.fullName,
        age: contributorDemographics.age,
        dateOfBirth: contributorDemographics.dateOfBirth,
        gender: contributorDemographics.gender,
        motherTongue: contributorDemographics.motherTongue,
        country: contributorDemographics.country,
        city: contributorDemographics.city,
        dialect: contributorDemographics.dialect,
        educationLevel: contributorDemographics.educationLevel,
        profession: contributorDemographics.profession,
        tribeName: tribes.name,
        subTribeName: subTribes.name,
        villageName: villages.name,
        quarterName: quarters.name,
      })
      .from(contributorDemographics)
      .leftJoin(tribes, eq(tribes.id, contributorDemographics.tribeId))
      .leftJoin(subTribes, eq(subTribes.id, contributorDemographics.subTribeId))
      .leftJoin(villages, eq(villages.id, contributorDemographics.villageId))
      .leftJoin(quarters, eq(quarters.id, contributorDemographics.quarterId))
      .where(eq(contributorDemographics.userId, request.user!.id))
      .limit(1);
    return row ?? null;
  });

  // Fills in whichever optional demographics fields (sub-tribe, quarter,
  // dialect, education level, profession) were skipped at signup -- each
  // one, once set (here or during the original onboarding submit), becomes
  // permanently locked: any field that already has a value is silently left
  // untouched rather than overwritten, since these are meant to be provided
  // once, not edited.
  fastify.put("/me/demographics/optional", { preHandler: verifyToken }, async (request) => {
    const body = fillOptionalDemographicsSchema.parse(request.body);
    const userId = request.user!.id;

    const [current] = await db
      .select({
        tribeId: contributorDemographics.tribeId,
        subTribeId: contributorDemographics.subTribeId,
        villageId: contributorDemographics.villageId,
        quarterId: contributorDemographics.quarterId,
        dialect: contributorDemographics.dialect,
        educationLevel: contributorDemographics.educationLevel,
        profession: contributorDemographics.profession,
      })
      .from(contributorDemographics)
      .where(eq(contributorDemographics.userId, userId))
      .limit(1);

    if (!current) {
      throw new HttpError(404, "NOT_FOUND", "Complete the sign-up demographics form first");
    }

    const [subTribeId, quarterId] = await Promise.all([
      !current.subTribeId && body.subTribes && body.subTribes.length > 0
        ? resolveSubTribeChain(current.tribeId, body.subTribes)
        : Promise.resolve(undefined),
      !current.quarterId && body.quarter ? getOrCreateQuarter(current.villageId, body.quarter) : Promise.resolve(undefined),
    ]);

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (subTribeId !== undefined) updates.subTribeId = subTribeId;
    if (quarterId !== undefined) updates.quarterId = quarterId;
    if (!current.dialect && body.dialect) updates.dialect = body.dialect;
    if (!current.educationLevel && body.educationLevel) updates.educationLevel = body.educationLevel;
    if (!current.profession && body.profession) updates.profession = body.profession;

    if (Object.keys(updates).length > 1) {
      await db.update(contributorDemographics).set(updates).where(eq(contributorDemographics.userId, userId));
    }

    const [updated] = await db
      .select({
        fullName: contributorDemographics.fullName,
        age: contributorDemographics.age,
        dateOfBirth: contributorDemographics.dateOfBirth,
        gender: contributorDemographics.gender,
        motherTongue: contributorDemographics.motherTongue,
        country: contributorDemographics.country,
        city: contributorDemographics.city,
        dialect: contributorDemographics.dialect,
        educationLevel: contributorDemographics.educationLevel,
        profession: contributorDemographics.profession,
        tribeName: tribes.name,
        subTribeName: subTribes.name,
        villageName: villages.name,
        quarterName: quarters.name,
      })
      .from(contributorDemographics)
      .leftJoin(tribes, eq(tribes.id, contributorDemographics.tribeId))
      .leftJoin(subTribes, eq(subTribes.id, contributorDemographics.subTribeId))
      .leftJoin(villages, eq(villages.id, contributorDemographics.villageId))
      .leftJoin(quarters, eq(quarters.id, contributorDemographics.quarterId))
      .where(eq(contributorDemographics.userId, userId))
      .limit(1);

    return updated;
  });

  fastify.post("/me/demographics", { preHandler: verifyToken }, async (request) => {
    const body = submitDemographicsSchema.parse(request.body);
    const userId = request.user!.id;

    // This is the one-time signup submission -- once it succeeds, tribe,
    // city, country and village are locked for the same reason
    // /me/demographics/optional already locks its own fields ("provided
    // once, not edited"). Without this, this route was a plain upsert: a
    // contributor could change their tribe/city at will to match a specific
    // reviewer, or an accomplice's, since peer review is scoped to exactly
    // those two fields (reviews.service.ts's getReviewScope) -- letting two
    // colluding accounts move in and out of the same scope to approve each
    // other's contributions.
    const [existing] = await db
      .select({ userId: contributorDemographics.userId })
      .from(contributorDemographics)
      .where(eq(contributorDemographics.userId, userId))
      .limit(1);
    if (existing) {
      throw new HttpError(409, "ALREADY_SUBMITTED", "Demographics have already been submitted and can't be changed here");
    }

    // tribe->subTribe and village->quarter are the only real dependency
    // chains here (subTribe needs tribeId, quarter needs villageId) -- tribe,
    // village, and language are otherwise independent of each other, so the
    // whole get-or-create graph runs as two parallel batches instead of up
    // to 5 sequential top-level awaits (each itself 1-3 round trips).
    const [tribeId, villageId, languageId] = await Promise.all([
      getOrCreateTribe(body.tribe),
      getOrCreateVillage(body.country, body.city, body.village),
      getOrCreateLanguageByName(body.motherTongue),
    ]);
    const [subTribeId, quarterId] = await Promise.all([
      body.subTribes && body.subTribes.length > 0 ? resolveSubTribeChain(tribeId, body.subTribes) : Promise.resolve(null),
      body.quarter ? getOrCreateQuarter(villageId, body.quarter) : Promise.resolve(null),
    ]);

    const values = {
      userId,
      fullName: body.fullName,
      age: calculateAge(body.dateOfBirth),
      dateOfBirth: body.dateOfBirth,
      gender: body.gender,
      motherTongue: body.motherTongue,
      tribeId,
      subTribeId,
      country: body.country,
      city: body.city,
      villageId,
      quarterId,
      dialect: body.dialect ?? null,
      educationLevel: body.educationLevel ?? null,
      profession: body.profession ?? null,
      updatedAt: new Date(),
    };

    // First-write-wins: the `existing` check above is a plain read, so two
    // concurrent submissions from the same (freshly-registered) user could
    // both pass it before either has inserted -- onConflictDoNothing plus
    // checking the (possibly empty) returning() is what actually makes this
    // race-safe, the same way a unique constraint backs every other
    // once-only write in this codebase. A lost race gets the same clean 409
    // as the pre-check above, not a raw constraint-violation 500.
    const [demographicsRow] = await db
      .insert(contributorDemographics)
      .values(values)
      .onConflictDoNothing({ target: contributorDemographics.userId })
      .returning();
    if (!demographicsRow) {
      throw new HttpError(409, "ALREADY_SUBMITTED", "Demographics have already been submitted and can't be changed here");
    }

    // These only make sense once the demographics insert above has actually
    // won -- the display-name update and the contributor-profile upsert are
    // independent of each other, so they still run concurrently, just after
    // (not alongside) the insert they're conditioned on.
    await Promise.all([
      // The signup form no longer collects a name -- this is the first real
      // name the user provides, so it becomes their display name too.
      db.update(users).set({ displayName: body.fullName, updatedAt: new Date() }).where(eq(users.id, userId)),
      db
        .insert(contributorProfiles)
        .values({ userId, primaryLanguageId: languageId })
        .onConflictDoUpdate({
          target: contributorProfiles.userId,
          set: { primaryLanguageId: languageId, updatedAt: new Date() },
        }),
    ]);

    invalidateOnboardingCache(userId);

    return demographicsRow;
  });
}
