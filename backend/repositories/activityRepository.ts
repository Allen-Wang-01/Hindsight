// Activity = progress events + applied memory changes, newest first. Scoped by goalId.
import { and, desc, eq, lt, or, type SQL } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { pg } from '../db/client.js'
import { memoryChanges, progressEvents, type MemoryChange, type ProgressEvent } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type ActivityItem =
    | { type: 'progress'; occurredAt: Date; id: string; event: ProgressEvent }
    | { type: 'change'; occurredAt: Date; id: string; change: MemoryChange }

export interface ActivityCursor {
    occurredAt: Date
    id: string
}

export interface ActivityPage {
    items: ActivityItem[]
    nextCursor: ActivityCursor | null
}

function before(occurredAt: PgColumn, id: PgColumn, cursor: ActivityCursor | undefined): SQL | undefined {
    if (!cursor) return undefined
    return or(lt(occurredAt, cursor.occurredAt), and(eq(occurredAt, cursor.occurredAt), lt(id, cursor.id)))
}

function compareDesc(a: ActivityItem, b: ActivityItem): number {
    const diff = b.occurredAt.getTime() - a.occurredAt.getTime()
    if (diff !== 0) return diff
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

export async function listByGoal(
    goalId: string,
    opts: { limit: number; cursor?: ActivityCursor },
    db: Db = pg,
): Promise<ActivityPage> {
    const { limit, cursor } = opts

    // Fetch up to limit + 1 from each source, merge, then cut.
    const [events, changes] = await Promise.all([
        db
            .select()
            .from(progressEvents)
            .where(and(eq(progressEvents.goalId, goalId), before(progressEvents.occurredAt, progressEvents.id, cursor)))
            .orderBy(desc(progressEvents.occurredAt), desc(progressEvents.id))
            .limit(limit + 1),
        db
            .select()
            .from(memoryChanges)
            .where(
                and(
                    eq(memoryChanges.goalId, goalId),
                    eq(memoryChanges.status, 'applied'),
                    before(memoryChanges.occurredAt, memoryChanges.id, cursor),
                ),
            )
            .orderBy(desc(memoryChanges.occurredAt), desc(memoryChanges.id))
            .limit(limit + 1),
    ])

    const merged: ActivityItem[] = [
        ...events.map((event) => ({ type: 'progress' as const, occurredAt: event.occurredAt, id: event.id, event })),
        ...changes.map((change) => ({ type: 'change' as const, occurredAt: change.occurredAt, id: change.id, change })),
    ].sort(compareDesc)

    const items = merged.slice(0, limit)
    const last = items[items.length - 1]
    const nextCursor = merged.length > limit && last ? { occurredAt: last.occurredAt, id: last.id } : null
    return { items, nextCursor }
}
