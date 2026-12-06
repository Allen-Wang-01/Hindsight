import { describe, expect, it } from 'vitest'
import { describeOperation, renderProposals } from '../../agent/proposalRender.js'
import type { GoalProposal } from '../../db/schema/index.js'

const T = new Date('2026-12-06T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000

function proposal(overrides: Partial<GoalProposal> = {}): GoalProposal {
    return {
        id: 'p1',
        userId: 'u1',
        goalId: 'g1',
        sessionId: 's1',
        runId: 'r1',
        operations: [{ op: 'complete_goal' }],
        status: 'pending',
        proposedAt: T,
        expiresAt: new Date(T.getTime() + 7 * DAY),
        resolvedAt: null,
        resolvedVia: null,
        createdAt: T,
        updatedAt: T,
        ...overrides,
    }
}

describe('describeOperation', () => {
    it('shows each field change with old and new values', () => {
        expect(
            describeOperation({
                op: 'update_goal',
                fields: { title: 'N2', successCriteria: null, dueDate: '2027-12-01' },
                before: { title: 'N3', successCriteria: 'Pass', dueDate: null },
                correction: true,
            }),
        ).toEqual([
            'title: "N3" → "N2" (correction)',
            'success criteria: "Pass" → none (correction)',
            'due date: none → 2027-12-01 (correction)',
        ])
        expect(describeOperation({ op: 'archive_goal' })).toEqual(['archive the goal'])
    })
})

describe('renderProposals', () => {
    it('lists pending proposals and what happened to resolved ones', () => {
        const text = renderProposals({
            pending: [proposal()],
            resolved: [
                proposal({ id: 'p2', status: 'stale', resolvedAt: T, resolvedVia: 'card' }),
                proposal({ id: 'p3', expiresAt: new Date(T.getTime() - DAY) }),
            ],
            goalTitles: new Map([['g1', 'JLPT N3']]),
            at: T,
        })
        expect(text.split('\n')).toEqual([
            'Proposals waiting for confirmation (the user answers on the confirmation card or in chat):',
            '  proposal p1 · goal g1 "JLPT N3" · proposed 2026-12-06 · expires 2026-12-13',
            '    - mark the goal completed',
            '',
            'Earlier proposals from this conversation:',
            '  proposal p2 · goal g1 "JLPT N3" · 2026-12-06 10:00 UTC via card · not applied: the goal changed after it was proposed',
            '    - mark the goal completed',
            '  proposal p3 · goal g1 "JLPT N3" · expired without an answer',
            '    - mark the goal completed',
        ])
    })
})
