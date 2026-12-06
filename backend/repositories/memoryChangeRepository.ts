// Scoped by goalId; callers verify goal ownership first.
import { randomUUID } from 'node:crypto'
import { and, desc, eq, lt, or } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { memoryChanges, type MemoryChange, type NewMemoryChange } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import type { ActivityCursor } from './activityRepository.js'

export async function insertMany(values: Omit<NewMemoryChange, 'id'>[], db: Db = pg): Promise<MemoryChange[]> {
    if (values.length === 0) return []
    return db
        .insert(memoryChanges)
        .values(values.map((v) => ({ ...v, id: randomUUID() })))
        .returning()
}

export async function listByGoal(goalId: string, opts: { limit: number }, db: Db = pg): Promise<MemoryChange[]> {
    return db
        .select()
        .from(memoryChanges)
        .where(eq(memoryChanges.goalId, goalId))
        .orderBy(desc(memoryChanges.occurredAt), desc(memoryChanges.id))
        .limit(opts.limit)
}

/** Applied changes, newest first, one page after the cursor. */
export async function listPageByGoal(
    goalId: string,
    opts: { limit: number; cursor?: ActivityCursor },
    db: Db = pg,
): Promise<{ items: MemoryChange[]; nextCursor: ActivityCursor | null }> {
    const { limit, cursor } = opts
    const rows = await db
        .select()
        .from(memoryChanges)
        .where(
            and(
                eq(memoryChanges.goalId, goalId),
                eq(memoryChanges.status, 'applied'),
                cursor
                    ? or(
                          lt(memoryChanges.occurredAt, cursor.occurredAt),
                          and(eq(memoryChanges.occurredAt, cursor.occurredAt), lt(memoryChanges.id, cursor.id)),
                      )
                    : undefined,
            ),
        )
        .orderBy(desc(memoryChanges.occurredAt), desc(memoryChanges.id))
        .limit(limit + 1)
    const items = rows.slice(0, limit)
    const last = items[items.length - 1]
    const nextCursor = rows.length > limit && last ? { occurredAt: last.occurredAt, id: last.id } : null
    return { items, nextCursor }
}
