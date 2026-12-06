import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, isNull, or, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { goals, type Goal, type GoalLifecycle, type NewGoal } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type GoalPatch = Partial<
    Pick<
        Goal,
        | 'title'
        | 'description'
        | 'motivation'
        | 'successCriteria'
        | 'baseline'
        | 'dueDate'
        | 'lifecycle'
        | 'typeData'
        | 'completedAt'
        | 'archivedAt'
        | 'progressSummary'
    >
>

export async function insert(values: Omit<NewGoal, 'id' | 'version'>, db: Db = pg): Promise<Goal> {
    const [row] = await db
        .insert(goals)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

/** Returns the goal only if it belongs to the user. */
export async function findById(userId: string, goalId: string, db: Db = pg): Promise<Goal | undefined> {
    const [row] = await db
        .select()
        .from(goals)
        .where(and(eq(goals.id, goalId), eq(goals.userId, userId)))
        .limit(1)
    return row
}

/** Same as findById but locks the row until the surrounding transaction ends. */
export async function findByIdForUpdate(userId: string, goalId: string, db: Db): Promise<Goal | undefined> {
    const [row] = await db
        .select()
        .from(goals)
        .where(and(eq(goals.id, goalId), eq(goals.userId, userId)))
        .limit(1)
        .for('update')
    return row
}

export async function listByUser(
    userId: string,
    opts: { lifecycle?: GoalLifecycle } = {},
    db: Db = pg,
): Promise<Goal[]> {
    const conditions = [eq(goals.userId, userId)]
    if (opts.lifecycle) conditions.push(eq(goals.lifecycle, opts.lifecycle))
    return db
        .select()
        .from(goals)
        .where(and(...conditions))
        .orderBy(desc(goals.createdAt))
}

export async function update(goalId: string, patch: GoalPatch, db: Db = pg): Promise<Goal | undefined> {
    const [row] = await db.update(goals).set(patch).where(eq(goals.id, goalId)).returning()
    return row
}

/** Atomically increments the version and returns the new value. */
export async function bumpVersion(goalId: string, db: Db = pg): Promise<number> {
    const [row] = await db
        .update(goals)
        .set({ version: sql`${goals.version} + 1` })
        .where(eq(goals.id, goalId))
        .returning({ version: goals.version })
    if (!row) throw new Error(`Goal not found: ${goalId}`)
    return row.version
}

export interface GoalRef {
    id: string
    userId: string
}

/** Goals of any user changed since their last upkeep pass, oldest change first. */
export async function listNeedingConsolidation(limit: number, db: Db = pg): Promise<GoalRef[]> {
    return db
        .select({ id: goals.id, userId: goals.userId })
        .from(goals)
        .where(or(isNull(goals.consolidatedAt), gt(goals.updatedAt, goals.consolidatedAt)))
        .orderBy(asc(goals.updatedAt))
        .limit(limit)
}

/** Records an upkeep pass without touching updated_at. */
export async function markConsolidated(goalId: string, at: Date, db: Db = pg): Promise<void> {
    await db
        .update(goals)
        .set({ consolidatedAt: at, updatedAt: sql`${goals.updatedAt}` })
        .where(eq(goals.id, goalId))
}

export async function findVersion(userId: string, goalId: string, db: Db = pg): Promise<number | undefined> {
    const [row] = await db
        .select({ version: goals.version })
        .from(goals)
        .where(and(eq(goals.id, goalId), eq(goals.userId, userId)))
        .limit(1)
    return row?.version
}
