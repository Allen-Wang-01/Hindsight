// Scoped by goalId; callers verify goal ownership first.
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { blockers, type Blocker, type BlockerStatus, type NewBlocker } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type BlockerPatch = Partial<Pick<Blocker, 'title' | 'description' | 'status' | 'resolvedAt'>>

export async function insert(values: Omit<NewBlocker, 'id'>, db: Db = pg): Promise<Blocker> {
    const [row] = await db
        .insert(blockers)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

export async function findById(goalId: string, id: string, db: Db = pg): Promise<Blocker | undefined> {
    const [row] = await db
        .select()
        .from(blockers)
        .where(and(eq(blockers.id, id), eq(blockers.goalId, goalId)))
        .limit(1)
    return row
}

export async function listByGoal(
    goalId: string,
    opts: { status?: BlockerStatus } = {},
    db: Db = pg,
): Promise<Blocker[]> {
    const conditions = [eq(blockers.goalId, goalId)]
    if (opts.status) conditions.push(eq(blockers.status, opts.status))
    return db
        .select()
        .from(blockers)
        .where(and(...conditions))
        .orderBy(desc(blockers.lastSeenAt))
}

/** listByGoal for several goals in one query; each goal's rows keep listByGoal's order. */
export async function listByGoalIds(
    goalIds: string[],
    opts: { status?: BlockerStatus } = {},
    db: Db = pg,
): Promise<Blocker[]> {
    if (goalIds.length === 0) return []
    const conditions = [inArray(blockers.goalId, goalIds)]
    if (opts.status) conditions.push(eq(blockers.status, opts.status))
    return db
        .select()
        .from(blockers)
        .where(and(...conditions))
        .orderBy(desc(blockers.lastSeenAt))
}

export async function update(
    goalId: string,
    id: string,
    patch: BlockerPatch,
    db: Db = pg,
): Promise<Blocker | undefined> {
    const [row] = await db
        .update(blockers)
        .set(patch)
        .where(and(eq(blockers.id, id), eq(blockers.goalId, goalId)))
        .returning()
    return row
}

/** Atomically adds one occurrence and reopens the blocker. */
export async function recordOccurrence(
    goalId: string,
    id: string,
    seenAt: Date,
    db: Db = pg,
): Promise<Blocker | undefined> {
    const [row] = await db
        .update(blockers)
        .set({
            occurrenceCount: sql`${blockers.occurrenceCount} + 1`,
            lastSeenAt: seenAt,
            status: 'open',
            resolvedAt: null,
        })
        .where(and(eq(blockers.id, id), eq(blockers.goalId, goalId)))
        .returning()
    return row
}
