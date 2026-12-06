// Scoped by goalId; callers verify goal ownership first. Queries with ByUser in the name filter by user_id.
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, gte, max } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { progressEvents, type NewProgressEvent, type ProgressEvent } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export async function insert(values: Omit<NewProgressEvent, 'id'>, db: Db = pg): Promise<ProgressEvent> {
    const [row] = await db
        .insert(progressEvents)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

/** Deletes the auto-generated todo_done events for a todo; returns how many were removed. */
export async function deleteTodoDoneEvents(goalId: string, todoId: string, db: Db = pg): Promise<number> {
    const rows = await db
        .delete(progressEvents)
        .where(
            and(
                eq(progressEvents.goalId, goalId),
                eq(progressEvents.todoId, todoId),
                eq(progressEvents.kind, 'todo_done'),
            ),
        )
        .returning({ id: progressEvents.id })
    return rows.length
}

export async function lastOccurredAt(goalId: string, db: Db = pg): Promise<Date | null> {
    const [row] = await db
        .select({ value: max(progressEvents.occurredAt) })
        .from(progressEvents)
        .where(eq(progressEvents.goalId, goalId))
    return row?.value ?? null
}

/** Events per goal for the user since `since`; goals with none are absent. */
export async function countByUserSince(userId: string, since: Date, db: Db = pg): Promise<Map<string, number>> {
    const rows = await db
        .select({ goalId: progressEvents.goalId, value: count() })
        .from(progressEvents)
        .where(and(eq(progressEvents.userId, userId), gte(progressEvents.occurredAt, since)))
        .groupBy(progressEvents.goalId)
    return new Map(rows.map((r) => [r.goalId, r.value]))
}

export async function listByGoal(goalId: string, opts: { limit: number }, db: Db = pg): Promise<ProgressEvent[]> {
    return db
        .select()
        .from(progressEvents)
        .where(eq(progressEvents.goalId, goalId))
        .orderBy(desc(progressEvents.occurredAt), desc(progressEvents.id))
        .limit(opts.limit)
}

export async function findById(goalId: string, id: string, db: Db = pg): Promise<ProgressEvent | undefined> {
    const [row] = await db
        .select()
        .from(progressEvents)
        .where(and(eq(progressEvents.id, id), eq(progressEvents.goalId, goalId)))
        .limit(1)
    return row
}

export async function update(
    goalId: string,
    id: string,
    patch: Partial<Pick<ProgressEvent, 'summary' | 'occurredAt'>>,
    db: Db = pg,
): Promise<ProgressEvent | undefined> {
    const [row] = await db
        .update(progressEvents)
        .set(patch)
        .where(and(eq(progressEvents.id, id), eq(progressEvents.goalId, goalId)))
        .returning()
    return row
}
