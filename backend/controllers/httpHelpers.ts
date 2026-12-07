// Shared request and error helpers for the JSON API controllers.
import type { Request, Response } from 'express'
import type { ActivityCursor } from '../repositories/activityRepository.js'
import { DomainValidationError, NotFoundError } from '../services/errors.js'

/** The authenticated user's id, or null. */
export function userIdOf(req: Request): string | null {
    const { user } = req as Request & { user?: { userId?: unknown } }
    return typeof user?.userId === 'string' ? user.userId : null
}

/** Sends 401 and returns null when the request is not authenticated. */
export function requireUserId(req: Request, res: Response): string | null {
    const userId = userIdOf(req)
    if (!userId) res.status(401).json({ error: 'Not authenticated' })
    return userId
}

/** A non-empty route parameter, or null. */
export function paramOf(req: Request, name: string): string | null {
    const value = req.params[name]
    return typeof value === 'string' && value.length > 0 ? value : null
}

/** Maps service errors to 404 / 400. Returns false for anything else, which the caller rethrows. */
export function sendServiceError(res: Response, err: unknown): boolean {
    if (err instanceof NotFoundError) {
        res.status(404).json({ error: err.message, entity: err.entity })
        return true
    }
    if (err instanceof DomainValidationError) {
        res.status(400).json({ error: err.message, code: err.code })
        return true
    }
    return false
}

/** Page cursors travel as opaque base64url JSON. */
export function encodeCursor(cursor: ActivityCursor): string {
    return Buffer.from(JSON.stringify({ t: cursor.occurredAt.toISOString(), id: cursor.id })).toString('base64url')
}

export function decodeCursor(raw: string): ActivityCursor | null {
    try {
        const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { t?: unknown; id?: unknown }
        if (typeof parsed.t !== 'string' || typeof parsed.id !== 'string') return null
        const occurredAt = new Date(parsed.t)
        return Number.isNaN(occurredAt.getTime()) ? null : { occurredAt, id: parsed.id }
    } catch {
        return null
    }
}

export interface PageQuery {
    limit?: number
    cursor?: ActivityCursor
}

/** Reads ?cursor=&limit=. Sends 400 and returns null for an invalid cursor. */
export function readPageQuery(req: Request, res: Response): PageQuery | null {
    const query: PageQuery = {}
    const rawCursor = req.query['cursor']
    if (typeof rawCursor === 'string' && rawCursor.length > 0) {
        const cursor = decodeCursor(rawCursor)
        if (!cursor) {
            res.status(400).json({ error: 'Invalid cursor' })
            return null
        }
        query.cursor = cursor
    }
    const rawLimit = req.query['limit']
    const limit = typeof rawLimit === 'string' ? Number.parseInt(rawLimit, 10) : NaN
    if (Number.isFinite(limit)) query.limit = limit
    return query
}
