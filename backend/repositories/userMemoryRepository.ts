// User memories and their change history. Every query filters by userId.
import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, gte, isNull, lt, or } from 'drizzle-orm'
import { pg } from '../db/client.js'
import {
    userMemories,
    userMemoryChanges,
    users,
    type NewUserMemory,
    type NewUserMemoryChange,
    type UserMemory,
    type UserMemoryChange,
} from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import type { ActivityCursor } from './activityRepository.js'

export type UserMemoryPatch = Partial<Pick<UserMemory, 'kind' | 'content' | 'validUntil' | 'status'>>

/** Locks the user row until the transaction ends, so concurrent writes see one count. */
export async function lockUser(userId: string, db: Db): Promise<boolean> {
    const rows = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
    return rows.length > 0
}

export async function insert(values: Omit<NewUserMemory, 'id'>, db: Db = pg): Promise<UserMemory> {
    const [row] = await db
        .insert(userMemories)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

export async function findById(userId: string, memoryId: string, db: Db = pg): Promise<UserMemory | undefined> {
    const [row] = await db
        .select()
        .from(userMemories)
        .where(and(eq(userMemories.id, memoryId), eq(userMemories.userId, userId)))
        .limit(1)
    return row
}

export async function update(
    userId: string,
    memoryId: string,
    patch: UserMemoryPatch,
    db: Db = pg,
): Promise<UserMemory> {
    const [row] = await db
        .update(userMemories)
        .set(patch)
        .where(and(eq(userMemories.id, memoryId), eq(userMemories.userId, userId)))
        .returning()
    if (!row) throw new Error('Update returned no row')
    return row
}

export async function deleteById(userId: string, memoryId: string, db: Db = pg): Promise<void> {
    await db.delete(userMemories).where(and(eq(userMemories.id, memoryId), eq(userMemories.userId, userId)))
}

function validCondition(userId: string, today: string) {
    return and(
        eq(userMemories.userId, userId),
        eq(userMemories.status, 'active'),
        or(isNull(userMemories.validUntil), gte(userMemories.validUntil, today)),
    )
}

/** Active memories not past valid_until on `today`. */
export async function countValid(userId: string, today: string, db: Db = pg): Promise<number> {
    const [row] = await db.select({ n: count() }).from(userMemories).where(validCondition(userId, today))
    return row?.n ?? 0
}

export async function listValid(userId: string, today: string, db: Db = pg): Promise<UserMemory[]> {
    return db
        .select()
        .from(userMemories)
        .where(validCondition(userId, today))
        .orderBy(asc(userMemories.createdAt), asc(userMemories.id))
}

/** Every memory of the user, any status, oldest first. */
export async function listByUser(userId: string, db: Db = pg): Promise<UserMemory[]> {
    return db
        .select()
        .from(userMemories)
        .where(eq(userMemories.userId, userId))
        .orderBy(asc(userMemories.createdAt), asc(userMemories.id))
}

export async function insertChange(
    values: Omit<NewUserMemoryChange, 'id'>,
    db: Db = pg,
): Promise<UserMemoryChange> {
    const [row] = await db
        .insert(userMemoryChanges)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

/** Empties old and new values of every change to one memory. */
export async function clearChangeValues(userId: string, memoryId: string, db: Db = pg): Promise<void> {
    await db
        .update(userMemoryChanges)
        .set({ oldValue: null, newValue: null })
        .where(and(eq(userMemoryChanges.userId, userId), eq(userMemoryChanges.memoryId, memoryId)))
}

/** Changes newest first, one page after the cursor. */
export async function listChangesPage(
    userId: string,
    opts: { limit: number; cursor?: ActivityCursor },
    db: Db = pg,
): Promise<{ items: UserMemoryChange[]; nextCursor: ActivityCursor | null }> {
    const { limit, cursor } = opts
    const rows = await db
        .select()
        .from(userMemoryChanges)
        .where(
            and(
                eq(userMemoryChanges.userId, userId),
                cursor
                    ? or(
                          lt(userMemoryChanges.occurredAt, cursor.occurredAt),
                          and(
                              eq(userMemoryChanges.occurredAt, cursor.occurredAt),
                              lt(userMemoryChanges.id, cursor.id),
                          ),
                      )
                    : undefined,
            ),
        )
        .orderBy(desc(userMemoryChanges.occurredAt), desc(userMemoryChanges.id))
        .limit(limit + 1)
    const items = rows.slice(0, limit)
    const last = items[items.length - 1]
    const nextCursor = rows.length > limit && last ? { occurredAt: last.occurredAt, id: last.id } : null
    return { items, nextCursor }
}
