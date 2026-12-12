// Scoped by goalId; callers verify goal ownership first. Queries with ByUser in the name filter by user_id.
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, gte, inArray, isNull, max } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { evidenceEmbeddings, progressEvents, type NewProgressEvent, type ProgressEvent } from '../db/schema/index.js'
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

/** lastOccurredAt for several goals in one query; goals with no progress are absent. */
export async function lastOccurredAtByGoalIds(goalIds: string[], db: Db = pg): Promise<Map<string, Date>> {
    if (goalIds.length === 0) return new Map()
    const rows = await db
        .select({ goalId: progressEvents.goalId, value: max(progressEvents.occurredAt) })
        .from(progressEvents)
        .where(inArray(progressEvents.goalId, goalIds))
        .groupBy(progressEvents.goalId)
    return new Map(rows.flatMap((r) => (r.value ? [[r.goalId, r.value] as const] : [])))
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

/** Events not yet folded into the goal's progress summary, newest first. */
export async function listUnsummarized(
    goalId: string,
    opts: { limit?: number } = {},
    db: Db = pg,
): Promise<ProgressEvent[]> {
    const query = db
        .select()
        .from(progressEvents)
        .where(and(eq(progressEvents.goalId, goalId), isNull(progressEvents.summarizedAt)))
        .orderBy(desc(progressEvents.occurredAt), desc(progressEvents.id))
    return opts.limit === undefined ? query : query.limit(opts.limit)
}

export async function markSummarized(goalId: string, ids: string[], at: Date, db: Db = pg): Promise<void> {
    if (ids.length === 0) return
    await db
        .update(progressEvents)
        .set({ summarizedAt: at })
        .where(and(eq(progressEvents.goalId, goalId), inArray(progressEvents.id, ids)))
}

/** Every event of the goal with the text of its embedding, if it has one. */
export async function listWithEvidence(
    goalId: string,
    db: Db = pg,
): Promise<{ event: ProgressEvent; embeddedContent: string | null }[]> {
    const rows = await db
        .select({ event: progressEvents, embeddedContent: evidenceEmbeddings.content })
        .from(progressEvents)
        .leftJoin(
            evidenceEmbeddings,
            and(eq(evidenceEmbeddings.kind, 'progress_event'), eq(evidenceEmbeddings.sourceId, progressEvents.id)),
        )
        .where(eq(progressEvents.goalId, goalId))
    return rows
}

/** Goals of the user that have progress recorded in this conversation. */
export async function listGoalIdsBySessionByUser(userId: string, sessionId: string, db: Db = pg): Promise<string[]> {
    const rows = await db
        .selectDistinct({ goalId: progressEvents.goalId })
        .from(progressEvents)
        .where(and(eq(progressEvents.userId, userId), eq(progressEvents.sourceSessionId, sessionId)))
    return rows.map((r) => r.goalId)
}

/** The user's progress events since `since` (business time), newest first. */
export async function listByUserSince(userId: string, since: Date, limit: number, db: Db = pg): Promise<ProgressEvent[]> {
    return db
        .select()
        .from(progressEvents)
        .where(and(eq(progressEvents.userId, userId), gte(progressEvents.occurredAt, since)))
        .orderBy(desc(progressEvents.occurredAt))
        .limit(limit)
}
