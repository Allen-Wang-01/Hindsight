// HTTP entry points for the home feed: list the cards, dismiss one, or run its actions.
import type { Request, Response } from 'express'
import type { Db } from '../db/types.js'
import type { TextClient } from '../lib/llmText.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { DomainValidationError } from '../services/errors.js'
import * as feed from '../services/feedService.js'
import { memoryJobs } from '../services/memoryUpkeep.js'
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
    execute: Handler
}

/** Sends 409 for a card that is no longer active; returns false for any other error. */
function sendConflict(res: Response, err: unknown): boolean {
    if (err instanceof DomainValidationError && err.code === 'suggestion_not_active') {
        res.status(409).json({ error: err.message, code: err.code })
        return true
    }
    return false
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
                if (!sendConflict(res, err) && !sendServiceError(res, err)) throw err
            }
        },

        /** POST /api/feed/:suggestionId/execute; refused while the conversation the card came from is running. */
        execute: async (req, res) => {
            const userId = requireUserId(req, res)
            if (!userId) return
            const suggestionId = paramOf(req, 'suggestionId') ?? ''
            try {
                const card = await feed.getActiveCard(userId, suggestionId, deps.db)
                if (card.sourceSessionId && (await sessionRepo.hasActiveRun(card.sourceSessionId, deps.db))) {
                    res.status(409).json({ error: 'A reply is still running in this conversation', code: 'session_busy' })
                    return
                }
                const result = await feed.execute(userId, suggestionId, deps.db ? { db: deps.db } : {})
                if (result.outcome === 'executed') memoryJobs.goalsChanged(userId, [result.goalId])
                res.json(result)
            } catch (err) {
                if (!sendConflict(res, err) && !sendServiceError(res, err)) throw err
            }
        },
    }
}
