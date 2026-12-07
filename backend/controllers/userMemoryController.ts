// HTTP entry points for the Memory page. Writes here come from the panel, so they carry no source.
import type { Request, Response } from 'express'
import type { UserMemory, UserMemoryKind } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import * as userMemory from '../services/userMemoryService.js'
import { encodeCursor, paramOf, readPageQuery, requireUserId, sendServiceError } from './httpHelpers.js'

export interface UserMemoryControllerDeps {
    db?: Db
}

type Handler = (req: Request, res: Response) => Promise<void>

export interface UserMemoryController {
    list: Handler
    create: Handler
    update: Handler
    restore: Handler
    remove: Handler
    listChanges: Handler
}

/** What the page needs of a memory; no user or run ids. */
function memoryView(m: UserMemory) {
    return {
        id: m.id,
        kind: m.kind,
        content: m.content,
        validUntil: m.validUntil,
        status: m.status,
        source: m.source,
        sourceSessionId: m.sourceSessionId,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
    }
}

type Body = Record<string, unknown>

function bodyOf(req: Request): Body {
    const body: unknown = req.body
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : {}
}

/** Checks the types of the fields present; values are validated by the service. Returns an error message or null. */
function checkFields(body: Body, required: boolean): string | null {
    if (required ? typeof body.kind !== 'string' : 'kind' in body && typeof body.kind !== 'string') {
        return 'kind must be a string'
    }
    if (required ? typeof body.content !== 'string' : 'content' in body && typeof body.content !== 'string') {
        return 'content must be a string'
    }
    if ('validUntil' in body && body.validUntil !== null && typeof body.validUntil !== 'string') {
        return 'validUntil must be a date string or null'
    }
    return null
}

export function createUserMemoryController(deps: UserMemoryControllerDeps = {}): UserMemoryController {
    const { db } = deps
    const opts = db ? { db } : {}

    return {
        /** GET /api/user-memory */
        async list(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const panel = await userMemory.listForPanel(userId, db)
            res.json({
                valid: panel.valid.map(memoryView),
                expired: panel.expired.map(memoryView),
                archived: panel.archived.map(memoryView),
                sessionTitles: Object.fromEntries(panel.sessionTitles),
                limits: {
                    maxMemories: userMemory.MAX_VALID_MEMORIES,
                    maxLength: userMemory.MAX_CONTENT_LENGTH,
                    validCount: panel.valid.length,
                },
            })
        },

        /** POST /api/user-memory  Body: { kind, content, validUntil? } */
        async create(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const body = bodyOf(req)
            const invalid = checkFields(body, true)
            if (invalid) {
                res.status(400).json({ error: invalid })
                return
            }
            try {
                const memory = await userMemory.remember(
                    userId,
                    {
                        kind: body.kind as UserMemoryKind,
                        content: body.content as string,
                        validUntil: (body.validUntil as string | null | undefined) ?? null,
                    },
                    opts,
                )
                res.status(201).json({ memory: memoryView(memory) })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** PATCH /api/user-memory/:memoryId  Body: { kind?, content?, validUntil? } */
        async update(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const body = bodyOf(req)
            const invalid = checkFields(body, false)
            if (invalid) {
                res.status(400).json({ error: invalid })
                return
            }
            if (!('kind' in body) && !('content' in body) && !('validUntil' in body)) {
                res.status(400).json({ error: 'Pass at least one of kind, content, validUntil' })
                return
            }
            try {
                const { memory } = await userMemory.update(
                    userId,
                    paramOf(req, 'memoryId') ?? '',
                    {
                        ...('kind' in body ? { kind: body.kind as UserMemoryKind } : {}),
                        ...('content' in body ? { content: body.content as string } : {}),
                        ...('validUntil' in body ? { validUntil: body.validUntil as string | null } : {}),
                    },
                    opts,
                )
                res.json({ memory: memoryView(memory) })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** POST /api/user-memory/:memoryId/restore */
        async restore(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            try {
                const memory = await userMemory.restore(userId, paramOf(req, 'memoryId') ?? '', opts)
                res.json({ memory: memoryView(memory) })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** DELETE /api/user-memory/:memoryId: permanent, and empties the memory's change history. */
        async remove(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            try {
                await userMemory.deleteByUser(userId, paramOf(req, 'memoryId') ?? '', opts)
                res.status(204).end()
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** GET /api/user-memory/changes?cursor=&limit= */
        async listChanges(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const pageQuery = readPageQuery(req, res)
            if (!pageQuery) return
            const page = await userMemory.listChanges(userId, pageQuery, db)
            res.json({
                items: page.items.map((c) => ({
                    id: c.id,
                    memoryId: c.memoryId,
                    kind: c.kind,
                    oldValue: c.oldValue,
                    newValue: c.newValue,
                    occurredAt: c.occurredAt,
                    sourceSessionId: c.sourceSessionId,
                })),
                nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
                sessionTitles: Object.fromEntries(page.sessionTitles),
            })
        },
    }
}
