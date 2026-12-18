/**
 * A member's standing after missed rotation contributions. The chain records the facts (the rotation module's
 * ContributionMissed events); this service applies the DAO's consequences:
 *
 *   MISS_LIMIT misses (default 2):
 *     - an elder or treasurer becomes an ordinary member (admin status is never touched here),
 *     - the member cannot vote or create proposals,
 *     - cannot be made an elder again for ELDER_BLOCK_DAYS (default 180),
 *     - and is moved to the end of the next rotation.
 *   Nothing is deleted. An officer other than the member can restore standing, with a written reason.
 *
 * A miss is counted once per (member, cycle, transaction), however often the chain is read.
 */
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { daoMemberMisses, daoMemberStanding, daoMemberships } from '../../shared/schema';

export class StandingError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
    this.name = 'StandingError';
  }
}

export const MISS_LIMIT = Number(process.env.ROTATION_MISS_LIMIT || 2);
export const ELDER_BLOCK_DAYS = Number(process.env.ROTATION_ELDER_BLOCK_DAYS || 180);

export type StandingRow = typeof daoMemberStanding.$inferSelect;

export async function getStanding(daoId: string, userId: string): Promise<StandingRow | null> {
  const [row] = await db.select().from(daoMemberStanding)
    .where(and(eq(daoMemberStanding.daoId, daoId), eq(daoMemberStanding.userId, userId))).limit(1);
  return row ?? null;
}

export async function listStanding(daoId: string): Promise<StandingRow[]> {
  return db.select().from(daoMemberStanding).where(eq(daoMemberStanding.daoId, daoId));
}

/** Refuse voting or proposing for a restricted member. */
export async function assertNotRestricted(daoId: string, userId: string): Promise<void> {
  const s = await getStanding(daoId, userId);
  if (s?.restricted) {
    throw new StandingError(403, 'Your standing is restricted after missed rotation contributions, so you cannot vote or make proposals. An officer can restore it.', 'RESTRICTED');
  }
}

/** Refuse making someone an elder while their block lasts. */
export async function assertElderEligible(daoId: string, userId: string, now = new Date()): Promise<void> {
  const s = await getStanding(daoId, userId);
  if (s?.elderBlockedUntil && s.elderBlockedUntil > now) {
    throw new StandingError(409, `This member cannot become an elder until ${s.elderBlockedUntil.toISOString().slice(0, 10)}, after missed rotation contributions.`, 'ELDER_BLOCKED');
  }
}

export async function isElderBlocked(daoId: string, userId: string, now = new Date()): Promise<boolean> {
  const s = await getStanding(daoId, userId);
  return !!(s?.elderBlockedUntil && s.elderBlockedUntil > now);
}

/**
 * Count one missed contribution and apply the consequences when the limit is reached. Idempotent: the same
 * (member, treasury, cycle, transaction) never counts twice.
 */
export async function recordMiss(input: {
  daoId: string; userId: string; treasury: string; cycle: number; txHash: string; now?: Date;
}): Promise<{ counted: boolean; restricted: boolean }> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const inserted = await tx.insert(daoMemberMisses).values({
      daoId: input.daoId, userId: input.userId, treasuryAddress: input.treasury.toLowerCase(), cycle: input.cycle, txHash: input.txHash.toLowerCase(),
    }).onConflictDoNothing().returning();
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'standing:' + input.daoId + ':' + input.userId}))`);
    const [existing] = await tx.select().from(daoMemberStanding)
      .where(and(eq(daoMemberStanding.daoId, input.daoId), eq(daoMemberStanding.userId, input.userId))).limit(1);
    if (!inserted.length) return { counted: false, restricted: !!existing?.restricted };

    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(daoMemberMisses)
      .where(and(eq(daoMemberMisses.daoId, input.daoId), eq(daoMemberMisses.userId, input.userId)));
    // After a restore, only misses after the restore count towards a new restriction.
    const since = existing?.restoredAt ?? null;
    const [{ m }] = since
      ? await tx.select({ m: sql<number>`count(*)::int` }).from(daoMemberMisses)
          .where(and(eq(daoMemberMisses.daoId, input.daoId), eq(daoMemberMisses.userId, input.userId), sql`${daoMemberMisses.createdAt} > ${since}`))
      : [{ m: n }];
    const reached = m >= MISS_LIMIT;

    if (!existing) {
      await tx.insert(daoMemberStanding).values({ daoId: input.daoId, userId: input.userId, missedTotal: n }).onConflictDoNothing();
    } else {
      await tx.update(daoMemberStanding).set({ missedTotal: n, updatedAt: now })
        .where(and(eq(daoMemberStanding.daoId, input.daoId), eq(daoMemberStanding.userId, input.userId)));
    }
    if (!reached || existing?.restricted) return { counted: true, restricted: !!existing?.restricted };

    const [m0] = await tx.select({ role: daoMemberships.role, isElder: daoMemberships.isElder, isAdmin: daoMemberships.isAdmin }).from(daoMemberships)
      .where(and(eq(daoMemberships.daoId, input.daoId), eq(daoMemberships.userId, input.userId))).limit(1);
    // Admins keep their role: only the elder or treasurer standing is taken away.
    const wasOfficer = !!m0 && !m0.isAdmin && String(m0.role) !== 'admin' && (m0.isElder || ['elder', 'treasurer'].includes(String(m0.role)));
    if (wasOfficer) {
      await tx.update(daoMemberships).set({ isElder: false, role: 'member' } as any)
        .where(and(eq(daoMemberships.daoId, input.daoId), eq(daoMemberships.userId, input.userId)));
    }
    await tx.update(daoMemberStanding).set({
      restricted: true, restrictedAt: now,
      restrictedReason: `Missed ${m} rotation contributions`,
      elderBlockedUntil: new Date(now.getTime() + ELDER_BLOCK_DAYS * 86_400_000),
      skipNextRotation: true,
      demotedFrom: wasOfficer ? String(m0!.role) : null,
      updatedAt: now,
    }).where(and(eq(daoMemberStanding.daoId, input.daoId), eq(daoMemberStanding.userId, input.userId)));
    return { counted: true, restricted: true };
  });
}

/** An officer other than the member restores standing, with a written reason. Elder status is not given back. */
export async function restoreStanding(input: { daoId: string; userId: string; byUserId: string; note: string; now?: Date }): Promise<StandingRow> {
  const note = String(input.note || '').trim();
  if (note.length < 10 || note.length > 500) throw new StandingError(400, 'Give a reason (10 to 500 characters).', 'BAD_NOTE');
  if (input.byUserId === input.userId) throw new StandingError(403, 'You cannot restore your own standing.', 'SELF_RESTORE');
  const [by] = await db.select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder }).from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, input.daoId), eq(daoMemberships.userId, input.byUserId), eq(daoMemberships.status, 'approved'))).limit(1);
  if (!by || !(by.isAdmin || by.isElder || ['admin', 'elder', 'treasurer'].includes(String(by.role)))) {
    throw new StandingError(403, 'Only an elder, treasurer or admin can restore standing.', 'NOT_AUTHORISED');
  }
  const s = await getStanding(input.daoId, input.userId);
  if (!s?.restricted) throw new StandingError(409, 'This member is not restricted.', 'NOT_RESTRICTED');
  const now = input.now ?? new Date();
  const [row] = await db.update(daoMemberStanding).set({
    restricted: false, skipNextRotation: false, restoredBy: input.byUserId, restoredNote: note, restoredAt: now, updatedAt: now,
  }).where(and(eq(daoMemberStanding.daoId, input.daoId), eq(daoMemberStanding.userId, input.userId))).returning();
  return row;
}

/** Orders a rotation: members who must be skipped this time go last, keeping everyone else's order. */
export function applySkips<T extends { userId: string }>(order: T[], skip: Set<string>): T[] {
  return [...order.filter((m) => !skip.has(m.userId)), ...order.filter((m) => skip.has(m.userId))];
}

/** After the skip has been used in a new rotation, clear the flag. */
export async function consumeSkips(daoId: string, userIds: string[]): Promise<void> {
  for (const userId of userIds) {
    await db.update(daoMemberStanding).set({ skipNextRotation: false, updatedAt: new Date() })
      .where(and(eq(daoMemberStanding.daoId, daoId), eq(daoMemberStanding.userId, userId)));
  }
}
