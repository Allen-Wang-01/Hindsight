process.env.ACCESS_TOKEN_SECRET = 'test-access-secret'

import express from 'express'
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))
vi.mock('../../middleware/rateLimiters.js', () => {
    const pass = (_req: unknown, _res: unknown, next: () => void) => next()
    return { apiRateLimiter: pass }
})

const { createProposalRouter } = await import('../../routes/proposals.js')
const goals = await import('../../services/goalService.js')
const proposals = await import('../../services/proposalService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')

const NOW = new Date('2026-12-06T10:00:00Z')

let t: TestDb
let user: User
let other: User
let app: express.Express
let clock = NOW

beforeAll(async () => {
    t = await createTestDb()
    app = express()
    app.use(express.json())
    app.use('/api/proposals', createProposalRouter({ db: t.db }))
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
    other = await insertTestUser(t.db)
    clock = NOW
    setClockForTests(() => clock)
})

afterEach(() => {
    resetClock()
})

function post(path: string, as: User = user) {
    return request(app)
        .post(path)
        .set('Authorization', `Bearer ${jwt.sign({ userId: as.id }, process.env.ACCESS_TOKEN_SECRET!)}`)
}

async function setup(sessionId: string | null = null) {
    const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3', dueDate: '2027-07-05' }, { db: t.db })
    const source = sessionId ? { sessionId, runId: 'r1' } : { runId: 'r1' }
    const proposal = await proposals.propose(
        user.id,
        goal.id,
        [{ op: 'update_goal', fields: { dueDate: '2027-12-01' } }],
        { source, db: t.db },
    )
    return { goal, proposal: proposal! }
}

describe('POST /api/proposals/:id/confirm', () => {
    it('applies the proposal and returns it with its changes', async () => {
        const { goal, proposal } = await setup()
        const res = await post(`/api/proposals/${proposal.id}/confirm`)

        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({
            outcome: 'applied',
            version: 2,
            proposal: {
                id: proposal.id,
                goalId: goal.id,
                status: 'applied',
                resolvedVia: 'card',
                changes: ['due date: 2027-07-05 → 2027-12-01'],
            },
        })
        expect((await goals.getGoal(user.id, goal.id, t.db)).dueDate).toBe('2027-12-01')

        const again = await post(`/api/proposals/${proposal.id}/confirm`)
        expect(again.status).toBe(409)
        expect(again.body.code).toBe('proposal_not_pending')
    })

    it('returns 409 while a run is answering in the conversation', async () => {
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        const { proposal } = await setup(session.id)
        await sessionRepo.tryAcquireRun(session.id, 'r2', t.db)

        const res = await post(`/api/proposals/${proposal.id}/confirm`)
        expect(res.status).toBe(409)
        expect(res.body.code).toBe('session_busy')

        await sessionRepo.releaseRun(session.id, 'r2', t.db)
        expect((await post(`/api/proposals/${proposal.id}/confirm`)).status).toBe(200)
    })

    it('returns 409 for an expired proposal and 404 for another user', async () => {
        const { proposal } = await setup()
        expect((await post(`/api/proposals/${proposal.id}/confirm`, other)).status).toBe(404)

        clock = new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000)
        const res = await post(`/api/proposals/${proposal.id}/confirm`)
        expect(res.status).toBe(409)
        expect(res.body.code).toBe('proposal_expired')
    })
})

describe('POST /api/proposals/:id/reject', () => {
    it('rejects the proposal and leaves the goal unchanged', async () => {
        const { goal, proposal } = await setup()
        const res = await post(`/api/proposals/${proposal.id}/reject`)

        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({ outcome: 'rejected', proposal: { status: 'rejected', resolvedVia: 'card' } })
        expect((await goals.getGoal(user.id, goal.id, t.db)).dueDate).toBe('2027-07-05')
    })
})
