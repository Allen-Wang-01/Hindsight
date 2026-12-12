// HTTP entry points for the home feed: list the cards and dismiss one.
import type { Request, Response } from 'express'
import type { Db } from '../db/types.js'
import type { TextClient } from '../lib/llmText.js'
import { DomainValidationError } from '../services/errors.js'
import * as feed from '../services/feedService.js'
import { paramOf, requireUserId, sendServiceError } from './httpHelpers.js'

export interface FeedControllerDeps {
    db?: Db
    /** Model client for card wording; tests pass a fake. */
    client?: TextClient
    trace?: boolean
}

type Handler = (req: Request, res: Response) => Promise<void>

export interface FeedController {
    list: Handler
    dismiss: Handler
}

export function createFeedController(deps: FeedControllerDeps = {}): FeedController {
    return {
        /** GET /api/feed */
        list: async (req, res) => {
            const userId = requireUserId(req, res)
            if (!userId) return
            res.json({ cards: await feed.listFeed(userId, deps) })
        },

        /** POST /api/feed/:suggestionId/dismiss { reason?, note? } */
        dismiss: async (req, res) => {
            const userId = requireUserId(req, res)
            if (!userId) return
            const body = (req.body ?? {}) as feed.DismissInput
            try {
                const result = await feed.dismiss(
                    userId,
                    paramOf(req, 'suggestionId') ?? '',
                    { reason: body.reason, note: body.note },
                    deps.db ? { db: deps.db } : {},
                )
                res.json(result)
            } catch (err) {
                if (err instanceof DomainValidationError && err.code === 'suggestion_not_active') {
                    res.status(409).json({ error: err.message, code: err.code })
                    return
                }
                if (!sendServiceError(res, err)) throw err
            }
        },
    }
}
