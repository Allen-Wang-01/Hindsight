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
