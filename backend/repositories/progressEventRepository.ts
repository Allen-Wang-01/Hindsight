// Scoped by goalId; callers verify goal ownership first.
import { randomUUID } from 'node:crypto'
import { and, desc, eq, max } from 'drizzle-orm'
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

export async function listByGoal(goalId: string, opts: { limit: number }, db: Db = pg): Promise<ProgressEvent[]> {
    return db
        .select()
        .from(progressEvents)
        .where(eq(progressEvents.goalId, goalId))
        .orderBy(desc(progressEvents.occurredAt), desc(progressEvents.id))
        .limit(opts.limit)
}
