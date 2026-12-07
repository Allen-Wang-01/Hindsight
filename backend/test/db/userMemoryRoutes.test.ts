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

const { createUserMemoryRouter } = await import('../../routes/userMemory.js')
const userMemory = await import('../../services/userMemoryService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')

const NOW = new Date('2026-12-07T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000

let t: TestDb
let user: User
let other: User
let app: express.Express
let clock = NOW

beforeAll(async () => {
    t = await createTestDb()
    app = express()
    app.use(express.json())
    app.use('/api/user-memory', createUserMemoryRouter({ db: t.db }))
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

function auth(u: User) {
    return `Bearer ${jwt.sign({ userId: u.id }, process.env.ACCESS_TOKEN_SECRET!)}`
}

function api(method: 'get' | 'post' | 'patch' | 'delete', path: string, as: User = user) {
    return request(app)[method](`/api/user-memory${path}`).set('Authorization', auth(as))
}

function tick() {
    clock = new Date(clock.getTime() + 1000)
}

describe('GET /api/user-memory', () => {
    it('requires authentication', async () => {
        await request(app).get('/api/user-memory').expect(401)
    })

    it('groups memories, names the source conversation and reports limits', async () => {
        const session = await sessionRepo.insert({ userId: user.id, workingSet: [] }, t.db)
        await sessionRepo.setTitle(session.id, 'Study habits', t.db)
        const fromChat = await userMemory.remember(
            user.id,
            { kind: 'preference', content: 'Mornings' },
            { source: { sessionId: session.id, runId: 'r1' }, db: t.db },
        )
        const expiring = await userMemory.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-08' },
            { db: t.db },
        )
        const gone = await userMemory.remember(user.id, { kind: 'fact', content: 'Old fact' }, { db: t.db })
        await userMemory.archive(user.id, gone.id, { db: t.db })
        await userMemory.remember(other.id, { kind: 'fact', content: 'Theirs' }, { db: t.db })
        clock = new Date(NOW.getTime() + 2 * DAY)

        const res = await api('get', '/').expect(200)
        expect(res.body.valid).toEqual([
            {
                id: fromChat.id,
                kind: 'preference',
                content: 'Mornings',
                validUntil: null,
                status: 'active',
                source: 'chat',
                sourceSessionId: session.id,
                createdAt: expect.any(String),
                updatedAt: expect.any(String),
            },
        ])
        expect(res.body.expired.map((m: { id: string }) => m.id)).toEqual([expiring.id])
        expect(res.body.archived.map((m: { id: string }) => m.id)).toEqual([gone.id])
        expect(res.body.sessionTitles).toEqual({ [session.id]: 'Study habits' })
        expect(res.body.limits).toEqual({ maxMemories: 50, maxLength: 300, validCount: 1 })
        expect(res.body.valid[0]).not.toHaveProperty('userId')
    })
})

describe('POST /api/user-memory', () => {
    it('adds a memory from the panel', async () => {
        const res = await api('post', '/')
            .send({ kind: 'context', content: ' Traveling ', validUntil: '2026-12-20' })
            .expect(201)
        expect(res.body.memory).toMatchObject({
            kind: 'context',
            content: 'Traveling',
            validUntil: '2026-12-20',
            source: 'panel',
            sourceSessionId: null,
        })
    })

    it('rejects bad bodies and values with 400 and a code', async () => {
        await api('post', '/').send({ content: 'x' }).expect(400)
        await api('post', '/').send({ kind: 'fact', content: 5 }).expect(400)
        await api('post', '/').send({ kind: 'fact', content: 'x', validUntil: 3 }).expect(400)
        const long = await api('post', '/').send({ kind: 'fact', content: 'x'.repeat(301) }).expect(400)
        expect(long.body.code).toBe('content_too_long')
        const past = await api('post', '/').send({ kind: 'fact', content: 'x', validUntil: '2026-01-01' }).expect(400)
        expect(past.body.code).toBe('invalid_date')
        const kind = await api('post', '/').send({ kind: 'mood', content: 'x' }).expect(400)
        expect(kind.body.code).toBe('invalid_type')
    })

    it('answers memory_full at the limit', async () => {
        for (let i = 0; i < userMemory.MAX_VALID_MEMORIES; i++) {
            await userMemory.remember(user.id, { kind: 'fact', content: `f${i}` }, { db: t.db })
        }
        const res = await api('post', '/').send({ kind: 'fact', content: 'one more' }).expect(400)
        expect(res.body.code).toBe('memory_full')
    })
})

describe('PATCH /api/user-memory/:memoryId', () => {
    it('edits fields and clears valid_until with null', async () => {
        const m = await userMemory.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-20' },
            { db: t.db },
        )
        const res = await api('patch', `/${m.id}`).send({ content: 'Working from home', validUntil: null }).expect(200)
        expect(res.body.memory).toMatchObject({ content: 'Working from home', validUntil: null })
    })

    it('rejects an empty body, archived memories and other users', async () => {
        const m = await userMemory.remember(user.id, { kind: 'fact', content: 'x' }, { db: t.db })
        await api('patch', `/${m.id}`).send({}).expect(400)
        await api('patch', `/${m.id}`, other).send({ content: 'y' }).expect(404)
        await api('patch', '/missing').send({ content: 'y' }).expect(404)
        await userMemory.archive(user.id, m.id, { db: t.db })
        const res = await api('patch', `/${m.id}`).send({ content: 'y' }).expect(400)
        expect(res.body.code).toBe('memory_not_active')
    })
})

describe('POST /api/user-memory/:memoryId/restore', () => {
    it('restores an archived memory once', async () => {
        const m = await userMemory.remember(user.id, { kind: 'fact', content: 'x' }, { db: t.db })
        await userMemory.archive(user.id, m.id, { db: t.db })
        await api('post', `/${m.id}/restore`, other).expect(404)
        const res = await api('post', `/${m.id}/restore`).expect(200)
        expect(res.body.memory.status).toBe('active')
        const again = await api('post', `/${m.id}/restore`).expect(400)
        expect(again.body.code).toBe('memory_already_active')
    })
})

describe('DELETE /api/user-memory/:memoryId', () => {
    it("deletes for good, empties history, and leaves other users' memories alone", async () => {
        const m = await userMemory.remember(user.id, { kind: 'fact', content: 'Secret' }, { db: t.db })
        await api('delete', `/${m.id}`, other).expect(404)
        tick()
        await api('delete', `/${m.id}`).expect(204)
        await api('delete', `/${m.id}`).expect(404)

        const list = await api('get', '/').expect(200)
        expect(list.body.valid).toEqual([])
        const changes = await api('get', '/changes').expect(200)
        expect(changes.body.items.map((c: { kind: string }) => c.kind)).toEqual(['delete', 'create'])
        for (const c of changes.body.items) {
            expect(c.oldValue).toBeNull()
            expect(c.newValue).toBeNull()
        }
    })
})

describe('GET /api/user-memory/changes', () => {
    it('pages with an opaque cursor and names source conversations', async () => {
        const session = await sessionRepo.insert({ userId: user.id, workingSet: [] }, t.db)
        for (let i = 0; i < 3; i++) {
            tick()
            await userMemory.remember(
                user.id,
                { kind: 'fact', content: `f${i}` },
                { source: { sessionId: session.id, runId: 'r1' }, db: t.db },
            )
        }
        const first = await api('get', '/changes?limit=2').expect(200)
        expect(first.body.items.map((c: { newValue: { content: string } }) => c.newValue.content)).toEqual(['f2', 'f1'])
        expect(first.body.items[0]).toMatchObject({ kind: 'create', sourceSessionId: session.id })
        expect(first.body.sessionTitles).toEqual({ [session.id]: null })
        expect(typeof first.body.nextCursor).toBe('string')

        const second = await api('get', `/changes?limit=2&cursor=${first.body.nextCursor}`).expect(200)
        expect(second.body.items.map((c: { newValue: { content: string } }) => c.newValue.content)).toEqual(['f0'])
        expect(second.body.nextCursor).toBeNull()

        await api('get', '/changes?cursor=not-a-cursor').expect(400)
        const theirs = await api('get', '/changes', other).expect(200)
        expect(theirs.body.items).toEqual([])
    })
})
