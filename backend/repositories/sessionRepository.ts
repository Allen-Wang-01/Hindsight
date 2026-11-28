import { randomUUID } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { sessions, type NewSession, type Session, type WorkingSetEntry } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export async function insert(values: Omit<NewSession, 'id'>, db: Db = pg): Promise<Session> {
    const [row] = await db
        .insert(sessions)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

/** Returns the session only if it belongs to the user. */
export async function findById(userId: string, sessionId: string, db: Db = pg): Promise<Session | undefined> {
    const [row] = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
        .limit(1)
    return row
}

/** Most recent conversation first. */
export async function listByUser(userId: string, opts: { limit: number }, db: Db = pg): Promise<Session[]> {
    return db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, userId))
        // Matches the index; sessions with no messages yet come last.
        .orderBy(sql`${sessions.lastMessageAt} desc nulls last`, desc(sessions.createdAt))
        .limit(opts.limit)
}

export async function updateWorkingSet(
    sessionId: string,
    workingSet: WorkingSetEntry[],
    db: Db = pg,
): Promise<void> {
    await db.update(sessions).set({ workingSet }).where(eq(sessions.id, sessionId))
}

export async function touch(sessionId: string, lastMessageAt: Date, db: Db = pg): Promise<void> {
    await db.update(sessions).set({ lastMessageAt }).where(eq(sessions.id, sessionId))
}
