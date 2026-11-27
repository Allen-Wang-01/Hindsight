import { randomUUID } from 'node:crypto'
import { eq, or } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { users, type User } from '../db/schema/index.js'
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
