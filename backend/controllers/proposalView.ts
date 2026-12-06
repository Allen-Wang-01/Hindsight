// The JSON shape of a goal proposal, shared by the proposal, conversation and goal routes.
import { describeProposal } from '../agent/proposalRender.js'
import type { GoalProposal } from '../db/schema/index.js'
import { now } from '../lib/clock.js'
import { effectiveStatus } from '../services/proposalService.js'

export function proposalView(p: GoalProposal, at: Date = now()) {
    return {
        id: p.id,
        goalId: p.goalId,
        sessionId: p.sessionId,
        status: effectiveStatus(p, at),
        changes: describeProposal(p),
        operations: p.operations,
        proposedAt: p.proposedAt,
        expiresAt: p.expiresAt,
        resolvedAt: p.resolvedAt,
        resolvedVia: p.resolvedVia,
    }
}

export type ProposalView = ReturnType<typeof proposalView>
