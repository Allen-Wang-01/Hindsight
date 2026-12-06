import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMBEDDING_DIMENSIONS, evidenceEmbeddings, type User } from '../../db/schema/index.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const repo = await import('../../repositories/evidenceRepository.js')
const goals = await import('../../services/goalService.js')

const T = new Date('2026-12-06T10:00:00Z')

let t: TestDb
let user: User

beforeAll(async () => {
    t = await createTestDb()
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
})

/** A unit vector mostly along axis `main`, with a little of axis `side`. */
function vec(main: number, side?: number, sideWeight = 0.3): number[] {
    const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    v[main] = 1
    if (side !== undefined) v[side] = sideWeight
    return v
}

function save(values: Partial<Parameters<typeof repo.upsert>[0]> & { sourceId: string; embedding: number[] }) {
    return repo.upsert({ userId: user.id, kind: 'progress_event', content: values.sourceId, occurredAt: T, ...values }, t.db)
}

describe('evidenceRepository', () => {
    it('ranks rows by cosine similarity within the user, optionally within a goal', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const other = await insertTestUser(t.db)
        await save({ sourceId: 'e1', goalId: goal.id, content: 'near', embedding: vec(0, 1, 0.1) })
        await save({ sourceId: 'e2', goalId: goal.id, content: 'farther', embedding: vec(0, 1, 1) })
        await save({ sourceId: 's1', kind: 'session_summary', content: 'unrelated', embedding: vec(2) })
        await save({ sourceId: 'e3', userId: other.id, content: 'theirs', embedding: vec(0) })

        const hits = await repo.search(user.id, vec(0), { limit: 5 }, t.db)
        expect(hits.map((h) => h.content)).toEqual(['near', 'farther', 'unrelated'])
        expect(hits[0]!.similarity).toBeGreaterThan(0.99)
        expect(hits[2]!.similarity).toBeCloseTo(0)

        const inGoal = await repo.search(user.id, vec(0), { limit: 5, goalId: goal.id }, t.db)
        expect(inGoal.map((h) => h.sourceId)).toEqual(['e1', 'e2'])
    })

    it('overwrites the row of the same source and deletes by source', async () => {
        await save({ sourceId: 's1', kind: 'session_summary', content: 'old', embedding: vec(0) })
        await save({ sourceId: 's1', kind: 'session_summary', content: 'new', embedding: vec(1) })

        const rows = await t.db.select().from(evidenceEmbeddings)
        expect(rows.map((r) => r.content)).toEqual(['new'])
        expect((await repo.search(user.id, vec(1), { limit: 1 }, t.db))[0]!.similarity).toBeGreaterThan(0.99)

        await repo.deleteBySource('session_summary', 's1', t.db)
        expect(await t.db.select().from(evidenceEmbeddings)).toEqual([])
    })
})
