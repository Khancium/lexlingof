import type { FastifyReply, FastifyRequest } from "fastify";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { and, eq, isNull } from "drizzle-orm";

import { db } from "../db/index.js";
import { contributorProfiles, permissions, rolePermissions, userRole, userStats, users } from "../db/schema.js";

type Role = (typeof userRole.enumValues)[number];

declare module "fastify" {
  interface FastifyRequest {
    user?: { id: string; email: string; role: Role; isRestricted: boolean };
    requireOwnershipCheck?: boolean;
  }
}

/* -------------------------------------------------------------------------- */
/*                          Role permission cache (5 min)                     */
/* -------------------------------------------------------------------------- */

const ROLE_PERMISSIONS_CACHE_TTL_MS = 5 * 60 * 1000;

const rolePermissionsCache = new Map<Role, { codes: Set<string>; expiresAt: number }>();

async function getRolePermissionCodes(role: Role): Promise<Set<string>> {
  const cached = rolePermissionsCache.get(role);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.codes;
  }

  const rows = await db
    .select({ code: permissions.code })
    .from(rolePermissions)
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(eq(rolePermissions.role, role));

  const codes = new Set(rows.map((r) => r.code));
  rolePermissionsCache.set(role, { codes, expiresAt: Date.now() + ROLE_PERMISSIONS_CACHE_TTL_MS });
  return codes;
}

/* -------------------------------------------------------------------------- */
/*                       verifyToken user cache (30 sec)                      */
/* -------------------------------------------------------------------------- */

// verifyToken runs on nearly every request, so this DB round trip is the
// single biggest multiplier on perceived latency across the whole app (the
// backend and its DB are in different regions -- every round trip costs
// real wall-clock time). A short cache accepts up to 30s of staleness on
// suspend/deactivate in exchange for skipping that round trip on every
// other request for the same user -- the same tradeoff already made for
// role permissions below, just with a much shorter TTL since account
// status needs to propagate faster than permission changes do.
const USER_CACHE_TTL_MS = 30 * 1000;

type CachedUserRow = {
  id: string;
  email: string;
  role: Role;
  isActive: boolean;
  isSuspended: boolean;
  suspendedUntil: Date | null;
  isRestricted: boolean;
};

const userCache = new Map<string, { row: CachedUserRow; expiresAt: number }>();

async function getUserForToken(userId: string): Promise<CachedUserRow | null> {
  const cached = userCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.row;
  }

  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      isSuspended: users.isSuspended,
      suspendedUntil: users.suspendedUntil,
      isRestricted: users.isRestricted,
    })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);

  if (!row) return null;

  // A cool-off ban that has expired auto-lifts here rather than needing a
  // cron job -- the next request after suspendedUntil passes just works,
  // and the lifted state is what gets cached (and returned) below.
  if (row.isSuspended && row.suspendedUntil && row.suspendedUntil <= new Date()) {
    await db
      .update(users)
      .set({ isSuspended: false, suspendedUntil: null, suspendedReason: null, updatedAt: new Date() })
      .where(eq(users.id, userId));
    row.isSuspended = false;
    row.suspendedUntil = null;
  }

  userCache.set(userId, { row, expiresAt: Date.now() + USER_CACHE_TTL_MS });
  return row;
}

/** Called wherever a user's role/status changes so the cache can't serve a stale row past that point. */
export function invalidateUserCache(userId: string): void {
  userCache.delete(userId);
}

/* -------------------------------------------------------------------------- */
/*                                verifyToken                                 */
/* -------------------------------------------------------------------------- */

export async function verifyToken(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const authHeader = request.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : undefined;

  if (!token) {
    reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
    return;
  }

  let payload: JwtPayload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET!) as JwtPayload;
  } catch {
    reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
    return;
  }

  const userId = payload.sub;
  if (!userId) {
    reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
    return;
  }

  const row = await getUserForToken(userId);

  if (!row || !row.isActive || row.isSuspended) {
    reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
    return;
  }

  request.user = { id: row.id, email: row.email, role: row.role, isRestricted: row.isRestricted };
}

/**
 * Lighter than a suspension: blocks new contribution submissions but leaves
 * everything else (login, browsing, past contributions) untouched. Apply
 * only to the submission-buffer POST routes, after verifyToken.
 */
export async function blockIfRestricted(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.user?.isRestricted) {
    reply.code(403).send({
      code: "ACCOUNT_RESTRICTED",
      message: "Your account is restricted from submitting new contributions. Contact support if you think this is a mistake.",
    });
  }
}

/* -------------------------------------------------------------------------- */
/*                               requireOnboarded                             */
/* -------------------------------------------------------------------------- */

// Mirrors apps/web/app/(app)/layout.tsx's ONBOARDING_REQUIRED_SINCE exactly --
// that redirect-to-/onboarding gate was client-only, so a request made
// straight against the API (curl, a modified client, devtools) could create
// an account and submit contributions without ever completing it. Accounts
// from before the gate existed are grandfathered in the same way the
// frontend already grandfathers them.
const ONBOARDING_REQUIRED_SINCE = new Date("2026-11-25T10:41:20.000Z");

const ONBOARDING_CACHE_TTL_MS = 30 * 1000;
const onboardingCache = new Map<string, { onboarded: boolean; expiresAt: number }>();

/** Called wherever a user completes onboarding so the cache can't serve a stale "not onboarded" past that point. */
export function invalidateOnboardingCache(userId: string): void {
  onboardingCache.delete(userId);
}

async function isOnboarded(userId: string): Promise<boolean> {
  const cached = onboardingCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.onboarded;
  }

  const [row] = await db
    .select({ createdAt: users.createdAt, primaryLanguageId: contributorProfiles.primaryLanguageId })
    .from(users)
    .leftJoin(contributorProfiles, eq(contributorProfiles.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);

  const onboarded = !row || !!row.primaryLanguageId || row.createdAt < ONBOARDING_REQUIRED_SINCE;
  onboardingCache.set(userId, { onboarded, expiresAt: Date.now() + ONBOARDING_CACHE_TTL_MS });
  return onboarded;
}

/**
 * Apply after verifyToken on every route that lets a contributor submit new
 * content. Admins/volunteers were never sent through the onboarding form (it
 * only ever ran for self-registered contributors), so only "contributor" is
 * gated.
 */
export async function requireOnboarded(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!request.user) {
    reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
    return;
  }

  if (request.user.role !== "contributor") return;

  if (!(await isOnboarded(request.user.id))) {
    reply.code(403).send({
      code: "ONBOARDING_REQUIRED",
      message: "Please complete your profile before contributing.",
    });
  }
}

/* -------------------------------------------------------------------------- */
/*                               requirePermission                            */
/* -------------------------------------------------------------------------- */

/**
 * Same check as requirePermission, but callable inline from within a
 * handler -- needed where the required permission isn't known until after
 * looking at the request body/DB row (e.g. the generic audit-log undo
 * endpoint, which needs a different permission per resourceType).
 */
export async function hasPermission(role: Role, permission: string): Promise<boolean> {
  if (role === "super_admin") return true;
  const codes = await getRolePermissionCodes(role);
  return codes.has(permission);
}

export function requirePermission(permission: string) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!request.user) {
      reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
      return;
    }

    if (request.user.role === "super_admin") {
      return;
    }

    const codes = await getRolePermissionCodes(request.user.role as Role);
    if (!codes.has(permission)) {
      reply.code(403).send({ code: "FORBIDDEN", required: permission });
      return;
    }

    if (permission.endsWith(".own")) {
      request.requireOwnershipCheck = true;
    }
  };
}

/**
 * Volunteers hold concepts/scenes/sentences.manage, but their create and delete
 * actions are meant to go through the approval queue (gateVolunteerAction in
 * pending-changes.service.ts), and that queue only wraps the single-item
 * create/delete routes. The permanent-delete and bulk-delete routes bypass it
 * entirely, so a volunteer could erase any concept, scene or sentence (and its
 * images) with no review. Apply this to those routes so they stay admin-only.
 */
export async function forbidVolunteers(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.user?.role === "volunteer") {
    reply.code(403).send({
      code: "FORBIDDEN",
      message: "Volunteers can't do this directly -- ask an admin, or delete your own items one at a time for approval.",
    });
  }
}

/* -------------------------------------------------------------------------- */
/*                           requireReviewerEligibility                       */
/* -------------------------------------------------------------------------- */

/**
 * The boolean form of requireReviewerEligibility's check -- shared so a
 * handler that needs to branch on "could this user review" (rather than
 * reject the whole request) doesn't duplicate the SILVER-level lookup.
 */
export async function isReviewerEligible(userId: string, role: Role): Promise<boolean> {
  if (role !== "contributor") return true;

  const [stats] = await db.select({ level: userStats.level }).from(userStats).where(eq(userStats.userId, userId)).limit(1);
  const level = stats?.level ?? "BRONZE";
  // Peer review unlocks at SILVER -- see requireReviewerEligibility below.
  return level !== "BRONZE";
}

export function requireReviewerEligibility() {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!request.user) {
      reply.code(401).send({ code: "UNAUTHORIZED", message: "Invalid or missing token" });
      return;
    }

    // Peer review unlocks at SILVER -- this used to require GOLD, which
    // silently contradicted the frontend's canReview() gate and copy (both
    // already said SILVER), so a SILVER contributor got "Unlock Review
    // Access" showing 100%/threshold met and then a 403 the moment they
    // actually tried to load the queue.
    if (!(await isReviewerEligible(request.user.id, request.user.role))) {
      reply.code(403).send({ code: "INSUFFICIENT_LEVEL", required: "SILVER" });
      return;
    }
  };
}
