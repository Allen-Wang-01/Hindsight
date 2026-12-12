import { randomUUID } from 'node:crypto'
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { goals, messages, sessions, users, type User } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export class UserConflictError extends Error {
    constructor() {
        super('User already exists')
        this.name = 'UserConflictError'
    }
}

export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase()
}

// Drizzle may wrap the driver error, so check the cause as well.
export function isUniqueViolation(err: unknown): boolean {
    const codeOf = (e: unknown) =>
        typeof e === 'object' && e !== null && 'code' in e ? (e as { code: unknown }).code : undefined
    const cause = typeof err === 'object' && err !== null && 'cause' in err ? (err as { cause: unknown }).cause : undefined
    return codeOf(err) === '23505' || codeOf(cause) === '23505'
}

export async function findById(id: string, db: Db = pg): Promise<User | undefined> {
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1)
    return row
}

export async function findByEmail(email: string, db: Db = pg): Promise<User | undefined> {
    const [row] = await db.select().from(users).where(eq(users.email, normalizeEmail(email))).limit(1)
    return row
}

export async function existsByEmailOrUsername(email: string, username: string, db: Db = pg): Promise<boolean> {
    const [row] = await db
        .select({ id: users.id })
        .from(users)
        .where(or(eq(users.email, normalizeEmail(email)), eq(users.username, username.trim())))
        .limit(1)
    return row !== undefined
}

export async function create(
    input: { username: string; email: string; passwordHash: string },
    db: Db = pg,
): Promise<User> {
    try {
        const [row] = await db
            .insert(users)
            .values({
                id: randomUUID(),
                username: input.username.trim(),
                email: normalizeEmail(input.email),
                passwordHash: input.passwordHash,
            })
            .returning()
        if (!row) throw new Error('Insert returned no row')
        return row
    } catch (err) {
        if (isUniqueViolation(err)) throw new UserConflictError()
        throw err
    }
}

export async function setRefreshTokenHash(id: string, hash: string, db: Db = pg): Promise<void> {
    await db.update(users).set({ refreshTokenHash: hash }).where(eq(users.id, id))
}

export async function clearRefreshTokenByHash(hash: string, db: Db = pg): Promise<void> {
    await db.update(users).set({ refreshTokenHash: null }).where(eq(users.refreshTokenHash, hash))
}

/**
 * Users due for reflection (real time): not reflected since `reflectedBefore`, active since their last
 * reflection (a message or a goal write), and with no message after `quietSince`.
 */
export async function listNeedingReflection(
    opts: { reflectedBefore: Date; quietSince: Date },
    limit: number,
    db: Db = pg,
): Promise<{ id: string }[]> {
    const lastReflected = sql`coalesce(${users.reflectedAt}, '-infinity'::timestamptz)`
    const messagedSince = (since: unknown) => sql`exists (
        select 1 from ${messages} join ${sessions} on ${sessions.id} = ${messages.sessionId}
        where ${sessions.userId} = ${users.id} and ${messages.createdAt} > ${since}
    )`
    const goalWrittenSince = sql`exists (
        select 1 from ${goals} where ${goals.userId} = ${users.id} and ${goals.updatedAt} > ${lastReflected}
    )`
    return db
        .select({ id: users.id })
        .from(users)
        .where(
            and(
                or(isNull(users.reflectedAt), lt(users.reflectedAt, opts.reflectedBefore)),
                or(messagedSince(lastReflected), goalWrittenSince),
                sql`not ${messagedSince(sql`${opts.quietSince.toISOString()}::timestamptz`)}`,
            ),
        )
        .orderBy(sql`${users.reflectedAt} asc nulls first`)
        .limit(limit)
}

export async function markReflected(userId: string, at: Date, db: Db = pg): Promise<void> {
    await db.update(users).set({ reflectedAt: at }).where(eq(users.id, userId))
}

