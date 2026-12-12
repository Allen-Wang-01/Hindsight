import { randomUUID } from 'node:crypto'
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, notExists, or, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { messages, sessions, type NewSession, type Session, type WorkingSetEntry } from '../db/schema/index.js'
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

function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (c) => `\\${c}`)
}

/** Most recent conversation first. `query` matches the title, case-insensitively. */
export async function listByUser(
    userId: string,
    opts: { limit: number; query?: string },
    db: Db = pg,
): Promise<Session[]> {
    const query = opts.query?.trim()
    return db
        .select()
        .from(sessions)
        .where(
            and(
                eq(sessions.userId, userId),
                query ? ilike(sessions.title, `%${escapeLike(query)}%`) : undefined,
            ),
        )
        // Matches the index; sessions with no messages yet come last.
        .orderBy(sql`${sessions.lastMessageAt} desc nulls last`, desc(sessions.createdAt))
        .limit(opts.limit)
}

/** Saves what a run leaves behind: the working set and the skills loaded so far. */
export async function saveRunState(
    sessionId: string,
    state: { workingSet: WorkingSetEntry[]; loadedSkills: string[] },
    db: Db = pg,
): Promise<void> {
    await db.update(sessions).set(state).where(eq(sessions.id, sessionId))
}

export async function touch(sessionId: string, lastMessageAt: Date, db: Db = pg): Promise<void> {
    await db.update(sessions).set({ lastMessageAt }).where(eq(sessions.id, sessionId))
}

/** Sets the title the user chose, replacing any. Returns the session, or undefined if not found. */
export async function rename(userId: string, sessionId: string, title: string, db: Db = pg): Promise<Session | undefined> {
    const [row] = await db
        .update(sessions)
        .set({ title })
        .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
        .returning()
    return row
}

/**
 * Deletes the session unless a run holds it (a lock older than the TTL does not count).
 * Messages, tool calls and the summary embedding go with it through foreign keys.
 */
export async function deleteIdle(
    userId: string,
    sessionId: string,
    db: Db = pg,
): Promise<'deleted' | 'busy' | 'not_found'> {
    const rows = await db
        .delete(sessions)
        .where(
            and(
                eq(sessions.id, sessionId),
                eq(sessions.userId, userId),
                or(
                    isNull(sessions.activeRunId),
                    lt(sessions.activeRunStartedAt, sql`now() - make_interval(mins => ${RUN_LOCK_TTL_MINUTES})`),
                ),
            ),
        )
        .returning({ id: sessions.id })
    if (rows.length > 0) return 'deleted'
    return (await findById(userId, sessionId, db)) ? 'busy' : 'not_found'
}

/** Sets the title only if the session has none. Returns whether it was written. */
export async function setTitle(sessionId: string, title: string, db: Db = pg): Promise<boolean> {
    const rows = await db
        .update(sessions)
        .set({ title })
        .where(and(eq(sessions.id, sessionId), isNull(sessions.title)))
        .returning({ id: sessions.id })
    return rows.length > 0
}

/** Deletes the session only if it has no messages. Returns whether it was deleted. */
export async function deleteEmpty(sessionId: string, db: Db = pg): Promise<boolean> {
    const rows = await db
        .delete(sessions)
        .where(
            and(
                eq(sessions.id, sessionId),
                notExists(db.select({ id: messages.id }).from(messages).where(eq(messages.sessionId, sessionId))),
            ),
        )
        .returning({ id: sessions.id })
    return rows.length > 0
}

/** Titles of the user's sessions among ids; sessions without a title map to null. */
export async function listTitles(userId: string, ids: string[], db: Db = pg): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map()
    const rows = await db
        .select({ id: sessions.id, title: sessions.title })
        .from(sessions)
        .where(and(eq(sessions.userId, userId), inArray(sessions.id, ids)))
    return new Map(rows.map((r) => [r.id, r.title]))
}

export async function setSummary(sessionId: string, summary: string, summarizedAt: Date, db: Db = pg): Promise<void> {
    await db.update(sessions).set({ summary, summarizedAt }).where(eq(sessions.id, sessionId))
}

export interface SessionRef {
    id: string
    userId: string
}

/** Idle sessions of any user with messages newer than their summary, oldest first. Skips running ones. */
export async function listNeedingSummary(idleBefore: Date, limit: number, db: Db = pg): Promise<SessionRef[]> {
    return db
        .select({ id: sessions.id, userId: sessions.userId })
        .from(sessions)
        .where(
            and(
                isNotNull(sessions.lastMessageAt),
                lt(sessions.lastMessageAt, idleBefore),
                isNull(sessions.activeRunId),
                or(isNull(sessions.summarizedAt), lt(sessions.summarizedAt, sessions.lastMessageAt)),
            ),
        )
        .orderBy(sessions.lastMessageAt)
        .limit(limit)
}

/** Marks the session summarized as of `at`, keeping the summary it has. */
export async function markSummarized(sessionId: string, at: Date, db: Db = pg): Promise<void> {
    await db.update(sessions).set({ summarizedAt: at }).where(eq(sessions.id, sessionId))
}

/** A lock older than this is treated as left behind by a crashed process. */
export const RUN_LOCK_TTL_MINUTES = 10

/** Takes the session's run lock if it is free or stale. Returns false when another run holds it. */
export async function tryAcquireRun(sessionId: string, runId: string, db: Db = pg): Promise<boolean> {
    const rows = await db
        .update(sessions)
        .set({ activeRunId: runId, activeRunStartedAt: sql`now()` })
        .where(
            and(
                eq(sessions.id, sessionId),
                or(
                    isNull(sessions.activeRunId),
                    lt(sessions.activeRunStartedAt, sql`now() - make_interval(mins => ${RUN_LOCK_TTL_MINUTES})`),
                ),
            ),
        )
        .returning({ id: sessions.id })
    return rows.length > 0
}

/** True while a run holds the session's lock and the lock is not stale. */
export async function hasActiveRun(sessionId: string, db: Db = pg): Promise<boolean> {
    const rows = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
            and(
                eq(sessions.id, sessionId),
                isNotNull(sessions.activeRunId),
                gte(sessions.activeRunStartedAt, sql`now() - make_interval(mins => ${RUN_LOCK_TTL_MINUTES})`),
            ),
        )
        .limit(1)
    return rows.length > 0
}

/** Releases the lock only if this run still holds it. */
export async function releaseRun(sessionId: string, runId: string, db: Db = pg): Promise<void> {
    await db
        .update(sessions)
        .set({ activeRunId: null, activeRunStartedAt: null })
        .where(and(eq(sessions.id, sessionId), eq(sessions.activeRunId, runId)))
}

/** The user's conversations with a non-empty summary whose last message is at or after `since`; newest first. */
export async function listSummarizedSinceByUser(
    userId: string,
    since: Date,
    limit: number,
    db: Db = pg,
): Promise<Pick<Session, 'id' | 'title' | 'summary' | 'lastMessageAt'>[]> {
    return db
        .select({ id: sessions.id, title: sessions.title, summary: sessions.summary, lastMessageAt: sessions.lastMessageAt })
        .from(sessions)
        .where(
            and(
                eq(sessions.userId, userId),
                gte(sessions.lastMessageAt, since),
                isNotNull(sessions.summary),
                sql`${sessions.summary} <> ''`,
            ),
        )
        .orderBy(desc(sessions.lastMessageAt))
        .limit(limit)
}

