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

const { createFeedRouter } = await import('../../routes/feed.js')
const goals = await import('../../services/goalService.js')
const suggestionRepo = await import('../../repositories/suggestionRepository.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')

const START = new Date('2026-12-01T10:00:00Z')

let t: TestDb
let user: User
let other: User
let app: express.Express
let clock = START

beforeAll(async () => {
    t = await createTestDb()
    app = express()
    app.use(express.json())
    app.use('/api/feed', createFeedRouter({ db: t.db, trace: false }))
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
    other = await insertTestUser(t.db)
    clock = START
    setClockForTests(() => clock)
})

afterEach(() => {
    resetClock()
})

const auth = (as: User) => `Bearer ${jwt.sign({ userId: as.id }, process.env.ACCESS_TOKEN_SECRET!)}`

async function stalledCard() {
    await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
    clock = new Date(START.getTime() + 9 * 86_400_000)
    const res = await request(app).get('/api/feed').set('Authorization', auth(user))
    return res.body.cards[0] as { id: string }
}

describe('/api/feed', () => {
    it('requires authentication', async () => {
        expect((await request(app).get('/api/feed')).status).toBe(401)
    })

    it('lists the cards', async () => {
        await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        clock = new Date(START.getTime() + 9 * 86_400_000)
        const res = await request(app).get('/api/feed').set('Authorization', auth(user))

        expect(res.status).toBe(200)
        expect(res.body.cards).toHaveLength(1)
        expect(res.body.cards[0]).toMatchObject({ kind: 'stalled', goal: { title: 'JLPT N3' }, facts: { idleDays: 9 } })
    })

    it('dismisses a card, with 400, 404 and 409 for bad requests', async () => {
        const card = await stalledCard()
        const post = (as: User, body: object) =>
            request(app).post(`/api/feed/${card.id}/dismiss`).set('Authorization', auth(as)).send(body)

        expect((await post(user, { reason: 'bored' })).status).toBe(400)
        expect((await post(other, {})).status).toBe(404)

        const res = await post(user, { reason: 'not_relevant', note: 'not a priority' })
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ id: card.id, status: 'dismissed' })

        const again = await post(user, {})
        expect(again.status).toBe(409)
        expect(again.body.code).toBe('suggestion_not_active')

        const list = await request(app).get('/api/feed').set('Authorization', auth(user))
        expect(list.body.cards).toEqual([])
    })
})

describe('POST /api/feed/:id/execute', () => {
    it('runs the actions, then 409 once handled or while the source conversation is running', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        const card = (sessionId: string | null, key: string) =>
            suggestionRepo
                .insertMany(
                    [
                        {
                            userId: user.id,
                            goalId: goal.id,
                            source: 'extraction',
                            kind: 'progress',
                            dedupeKey: key,
                            title: 'Record practice',
                            body: 'You practised te-form.',
                            actions: [{ op: 'record_progress', summary: 'Practised te-form' }],
                            sourceSessionId: sessionId,
                            raisedAt: clock,
                        },
                    ],
                    t.db,
                )
                .then((rows) => rows[0]!)
        const post = (id: string) => request(app).post(`/api/feed/${id}/execute`).set('Authorization', auth(user))

        const first = await card(null, 'a')
        const ok = await post(first.id)
        expect(ok.status).toBe(200)
        expect(ok.body).toMatchObject({ outcome: 'executed', id: first.id, goalId: goal.id })
        expect((await post(first.id)).status).toBe(409)

        const busy = await card(session.id, 'b')
        await sessionRepo.tryAcquireRun(session.id, 'run-1', t.db)
        const res = await post(busy.id)
        expect(res.status).toBe(409)
        expect(res.body.code).toBe('session_busy')
    })
})

