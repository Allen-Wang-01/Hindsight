// Feed cards carry user_id, so lookups filter by the owner directly.
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, gte, inArray } from 'drizzle-orm'
import { pg } from '../db/client.js'
import {
    suggestions,
    type DismissReason,
    type NewSuggestion,
    type Suggestion,
    type SuggestionStatus,
} from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type SuggestionPatch = Partial<
    Pick<
        Suggestion,
        | 'status'
        | 'dismissReason'
        | 'dismissNote'
        | 'snoozedUntil'
        | 'resolvedAt'
        | 'title'
        | 'body'
        | 'chatOpener'
        | 'facts'
        | 'basis'
        | 'actions'
    >
>

const OPEN_STATUSES: SuggestionStatus[] = ['active', 'snoozed']

/** Inserts cards, skipping any whose dedupe key the user already has. Returns the inserted rows. */
export async function insertMany(values: Omit<NewSuggestion, 'id'>[], db: Db = pg): Promise<Suggestion[]> {
    if (values.length === 0) return []
    return db
        .insert(suggestions)
        .values(values.map((v) => ({ ...v, id: randomUUID() })))
        .onConflictDoNothing({ target: [suggestions.userId, suggestions.dedupeKey] })
        .returning()
}

export async function findById(userId: string, id: string, db: Db = pg): Promise<Suggestion | undefined> {
    const [row] = await db
        .select()
        .from(suggestions)
        .where(and(eq(suggestions.id, id), eq(suggestions.userId, userId)))
        .limit(1)
    return row
}

/** Active and snoozed cards. */
export async function listOpenByUser(userId: string, db: Db = pg): Promise<Suggestion[]> {
    return db
        .select()
        .from(suggestions)
        .where(and(eq(suggestions.userId, userId), inArray(suggestions.status, OPEN_STATUSES)))
}

/** The user's cards with these dedupe keys, in any status. */
export async function findByDedupeKeys(userId: string, keys: string[], db: Db = pg): Promise<Suggestion[]> {
    if (keys.length === 0) return []
    return db
        .select()
        .from(suggestions)
        .where(and(eq(suggestions.userId, userId), inArray(suggestions.dedupeKey, keys)))
}

/** Which of these dedupe keys the user already has a card for, in any status. */
export async function findExistingKeys(userId: string, keys: string[], db: Db = pg): Promise<Set<string>> {
    if (keys.length === 0) return new Set()
    const rows = await db
        .select({ key: suggestions.dedupeKey })
        .from(suggestions)
        .where(and(eq(suggestions.userId, userId), inArray(suggestions.dedupeKey, keys)))
    return new Set(rows.map((r) => r.key))
}

/** Cards raised at or after `since` (business time). */
export async function countRaisedSince(userId: string, since: Date, db: Db = pg): Promise<number> {
    const [row] = await db
        .select({ n: count() })
        .from(suggestions)
        .where(and(eq(suggestions.userId, userId), gte(suggestions.raisedAt, since)))
    return row?.n ?? 0
}

/** Kind and time of cards dismissed with `reason` at or after `since` (business time). */
export async function listDismissedSince(
    userId: string,
    reason: DismissReason,
    since: Date,
    db: Db = pg,
): Promise<{ kind: string; resolvedAt: Date | null }[]> {
    return db
        .select({ kind: suggestions.kind, resolvedAt: suggestions.resolvedAt })
        .from(suggestions)
        .where(
            and(
                eq(suggestions.userId, userId),
                eq(suggestions.status, 'dismissed'),
                eq(suggestions.dismissReason, reason),
                gte(suggestions.resolvedAt, since),
            ),
        )
}

export async function updateMany(userId: string, ids: string[], patch: SuggestionPatch, db: Db = pg): Promise<void> {
    if (ids.length === 0) return
    await db
        .update(suggestions)
        .set(patch)
        .where(and(eq(suggestions.userId, userId), inArray(suggestions.id, ids)))
}

/** Updates the card only while it has one of `fromStatuses`; returns undefined otherwise. */
export async function updateIfStatus(
    userId: string,
    id: string,
    fromStatuses: SuggestionStatus[],
    patch: SuggestionPatch,
    db: Db = pg,
): Promise<Suggestion | undefined> {
    const [row] = await db
        .update(suggestions)
        .set(patch)
        .where(and(eq(suggestions.id, id), eq(suggestions.userId, userId), inArray(suggestions.status, fromStatuses)))
        .returning()
    return row
}

/** Cards raised since `since` (business time), in any status, newest first. */
export async function listRaisedSince(userId: string, since: Date, db: Db = pg): Promise<Suggestion[]> {
    return db
        .select()
        .from(suggestions)
        .where(and(eq(suggestions.userId, userId), gte(suggestions.raisedAt, since)))
        .orderBy(desc(suggestions.raisedAt))
}
