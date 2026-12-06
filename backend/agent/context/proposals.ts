// The proposals section of the goal chat context: the user's pending proposals and this conversation's resolved ones.
import { pg } from '../../db/client.js'
import type { GoalProposal } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import { now } from '../../lib/clock.js'
import * as goalRepo from '../../repositories/goalRepository.js'
import * as proposalRepo from '../../repositories/proposalRepository.js'
import { effectiveStatus } from '../../services/proposalService.js'
import { renderProposals } from '../proposalRender.js'

export const RESOLVED_PROPOSALS_LIMIT = 5

export interface ProposalsContext {
    pending: GoalProposal[]
    resolved: GoalProposal[]
    text: string
}

/** sessionId is null for a conversation that has no session yet. */
export async function loadProposals(userId: string, sessionId: string | null, db: Db = pg): Promise<ProposalsContext> {
    const at = now()
    const [pendingRows, sessionRows, goals] = await Promise.all([
        proposalRepo.listPendingByUser(userId, db),
        sessionId ? proposalRepo.listBySession(userId, sessionId, { limit: 20 }, db) : Promise.resolve([]),
        goalRepo.listByUser(userId, {}, db),
    ])
    const pending = pendingRows.filter((p) => effectiveStatus(p, at) === 'pending')
    const resolved = sessionRows
        .filter((p) => effectiveStatus(p, at) !== 'pending')
        .slice(0, RESOLVED_PROPOSALS_LIMIT)
    const goalTitles = new Map(goals.map((g) => [g.id, g.title]))
    return { pending, resolved, text: renderProposals({ pending, resolved, goalTitles, at }) }
}
