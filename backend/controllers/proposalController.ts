// HTTP entry points for the confirmation card: confirm or reject a goal proposal without the model.
import type { Request, Response } from 'express'
import type { Db } from '../db/types.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { DomainValidationError } from '../services/errors.js'
import * as proposals from '../services/proposalService.js'
import { paramOf, requireUserId, sendServiceError } from './httpHelpers.js'
import { proposalView } from './proposalView.js'
import { memoryJobs } from '../services/memoryUpkeep.js'

export interface ProposalControllerDeps {
    db?: Db
}

type Handler = (req: Request, res: Response) => Promise<void>

export interface ProposalController {
    confirm: Handler
    reject: Handler
}

const CONFLICT_CODES = new Set(['proposal_not_pending', 'proposal_expired'])

export function createProposalController(deps: ProposalControllerDeps = {}): ProposalController {
    const { db } = deps

    /** Loads the proposal and refuses while a run is answering in its conversation. */
    async function resolve(
        req: Request,
        res: Response,
        action: (userId: string, proposalId: string) => Promise<unknown>,
    ): Promise<void> {
        const userId = requireUserId(req, res)
        if (!userId) return
        const proposalId = paramOf(req, 'proposalId') ?? ''
        try {
            const proposal = await proposals.getProposal(userId, proposalId, db)
            if (proposal.sessionId && (await sessionRepo.hasActiveRun(proposal.sessionId, db))) {
                res.status(409).json({ error: 'A reply is still running in this conversation', code: 'session_busy' })
                return
            }
            res.json(await action(userId, proposalId))
        } catch (err) {
            if (err instanceof DomainValidationError && CONFLICT_CODES.has(err.code)) {
                res.status(409).json({ error: err.message, code: err.code })
                return
            }
            if (!sendServiceError(res, err)) throw err
        }
    }

    return {
        /** POST /api/proposals/:proposalId/confirm */
        confirm: (req, res) =>
            resolve(req, res, async (userId, proposalId) => {
                const result = await proposals.apply(userId, proposalId, { via: 'card', ...(db ? { db } : {}) })
                if (result.outcome === 'applied') memoryJobs.goalsChanged(userId, [result.proposal.goalId])
                return { proposal: proposalView(result.proposal), outcome: result.outcome, version: result.version ?? null }
            }),

        /** POST /api/proposals/:proposalId/reject */
        reject: (req, res) =>
            resolve(req, res, async (userId, proposalId) => {
                const proposal = await proposals.reject(userId, proposalId, { via: 'card', ...(db ? { db } : {}) })
                return { proposal: proposalView(proposal), outcome: 'rejected' }
            }),
    }
}
