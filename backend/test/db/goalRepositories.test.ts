import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const goalRepo = await import('../../repositories/goalRepository.js')
const milestoneRepo = await import('../../repositories/milestoneRepository.js')
const todoRepo = await import('../../repositories/todoRepository.js')
const progressRepo = await import('../../repositories/progressEventRepository.js')
const blockerRepo = await import('../../repositories/blockerRepository.js')
const changeRepo = await import('../../repositories/memoryChangeRepository.js')
const activityRepo = await import('../../repositories/activityRepository.js')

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

const at = (iso: string) => new Date(iso)

async function newGoal(userId = user.id) {
    return goalRepo.insert({ userId, type: 'learning', title: 'JLPT N3' }, t.db)
}

describe('goalRepository', () => {
    it('inserts with defaults and scopes reads by user', async () => {
        const goal = await newGoal()
        expect(goal).toMatchObject({ lifecycle: 'active', version: 1, typeData: {}, dueDate: null })

        const other = await insertTestUser(t.db)
        expect(await goalRepo.findById(user.id, goal.id, t.db)).toMatchObject({ id: goal.id })
        expect(await goalRepo.findById(other.id, goal.id, t.db)).toBeUndefined()
        expect(await goalRepo.findVersion(other.id, goal.id, t.db)).toBeUndefined()
        expect(await goalRepo.listByUser(other.id, {}, t.db)).toEqual([])
    })

    it('filters by lifecycle and bumps version atomically', async () => {
        const goal = await newGoal()
        await goalRepo.update(goal.id, { lifecycle: 'archived' }, t.db)
        expect(await goalRepo.listByUser(user.id, { lifecycle: 'active' }, t.db)).toEqual([])
        expect(await goalRepo.listByUser(user.id, { lifecycle: 'archived' }, t.db)).toHaveLength(1)

        await Promise.all([goalRepo.bumpVersion(goal.id, t.db), goalRepo.bumpVersion(goal.id, t.db)])
        expect(await goalRepo.findVersion(user.id, goal.id, t.db)).toBe(3)
    })

    it('round-trips due dates as plain date strings', async () => {
        const goal = await goalRepo.insert(
            { userId: user.id, type: 'project', title: 'Ship', dueDate: '2027-07-05' },
            t.db,
        )
        expect(goal.dueDate).toBe('2027-07-05')
    })
})

describe('milestone and todo repositories', () => {
    it('appends positions, reorders and scopes by goal', async () => {
        const goal = await newGoal()
        const otherGoal = await newGoal()
        const ids: string[] = []
        for (const title of ['a', 'b', 'c']) {
            const position = await todoRepo.nextPosition(goal.id, t.db)
            ids.push((await todoRepo.insert({ goalId: goal.id, title, position }, t.db)).id)
        }
        expect((await todoRepo.listByGoal(goal.id, {}, t.db)).map((x) => x.title)).toEqual(['a', 'b', 'c'])

        await todoRepo.setPositions(goal.id, [ids[2]!, ids[0]!, ids[1]!], t.db)
        expect((await todoRepo.listByGoal(goal.id, {}, t.db)).map((x) => x.title)).toEqual(['c', 'a', 'b'])

        expect(await todoRepo.findById(otherGoal.id, ids[0]!, t.db)).toBeUndefined()
        expect(await todoRepo.update(otherGoal.id, ids[0]!, { title: 'x' }, t.db)).toBeUndefined()
    })

    it('starts milestone positions at 0 and filters todos by status', async () => {
        const goal = await newGoal()
        expect(await milestoneRepo.nextPosition(goal.id, t.db)).toBe(0)
        const m = await milestoneRepo.insert({ goalId: goal.id, title: 'M1', position: 0 }, t.db)
        expect(await milestoneRepo.nextPosition(goal.id, t.db)).toBe(1)

        const todo = await todoRepo.insert({ goalId: goal.id, milestoneId: m.id, title: 't', position: 0 }, t.db)
        await todoRepo.update(goal.id, todo.id, { status: 'done' }, t.db)
        expect(await todoRepo.listByGoal(goal.id, { status: 'open' }, t.db)).toEqual([])
        expect(await todoRepo.listByGoal(goal.id, { status: 'done' }, t.db)).toHaveLength(1)
    })
})

describe('progressEventRepository', () => {
    it('tracks the last occurrence and deletes only todo_done events for a todo', async () => {
        const goal = await newGoal()
        expect(await progressRepo.lastOccurredAt(goal.id, t.db)).toBeNull()

        const todo = await todoRepo.insert({ goalId: goal.id, title: 't', position: 0 }, t.db)
        const base = { goalId: goal.id, userId: user.id, summary: 's' }
        await progressRepo.insert({ ...base, kind: 'progress', occurredAt: at('2026-11-20T10:00:00Z') }, t.db)
        await progressRepo.insert(
            { ...base, kind: 'todo_done', todoId: todo.id, occurredAt: at('2026-11-25T10:00:00Z') },
            t.db,
        )
        expect(await progressRepo.lastOccurredAt(goal.id, t.db)).toEqual(at('2026-11-25T10:00:00Z'))

        expect(await progressRepo.deleteTodoDoneEvents(goal.id, todo.id, t.db)).toBe(1)
        expect(await progressRepo.lastOccurredAt(goal.id, t.db)).toEqual(at('2026-11-20T10:00:00Z'))
    })
})

describe('blockerRepository', () => {
    it('records a repeat occurrence and reopens a resolved blocker', async () => {
        const goal = await newGoal()
        const seen = at('2026-11-20T10:00:00Z')
        const blocker = await blockerRepo.insert(
            { goalId: goal.id, title: 'Listening speed', firstSeenAt: seen, lastSeenAt: seen },
            t.db,
        )
        await blockerRepo.update(goal.id, blocker.id, { status: 'resolved', resolvedAt: seen }, t.db)

        const later = at('2026-11-26T10:00:00Z')
        const updated = await blockerRepo.recordOccurrence(goal.id, blocker.id, later, t.db)
        expect(updated).toMatchObject({ occurrenceCount: 2, status: 'open', resolvedAt: null, lastSeenAt: later })
        expect(await blockerRepo.listByGoal(goal.id, { status: 'open' }, t.db)).toHaveLength(1)
    })
})

describe('activityRepository', () => {
    it('merges events and applied changes newest first, with cursor pagination', async () => {
        const goal = await newGoal()
        const base = { goalId: goal.id, userId: user.id }
        await progressRepo.insert({ ...base, kind: 'progress', summary: 'p1', occurredAt: at('2026-11-21T00:00:00Z') }, t.db)
        await progressRepo.insert({ ...base, kind: 'progress', summary: 'p2', occurredAt: at('2026-11-23T00:00:00Z') }, t.db)
        const change = { ...base, entity: 'goal' as const, entityId: goal.id }
        await changeRepo.insertMany(
            [
                { ...change, kind: 'create', occurredAt: at('2026-11-20T00:00:00Z') },
                { ...change, kind: 'update', field: 'title', occurredAt: at('2026-11-22T00:00:00Z') },
                { ...change, kind: 'update', field: 'dueDate', status: 'pending', occurredAt: at('2026-11-24T00:00:00Z') },
            ],
            t.db,
        )

        const page1 = await activityRepo.listByGoal(goal.id, { limit: 3 }, t.db)
        expect(page1.items.map((i) => i.occurredAt.toISOString().slice(0, 10))).toEqual([
            '2026-11-23',
            '2026-11-22',
            '2026-11-21',
        ])
        expect(page1.nextCursor).not.toBeNull()

        const page2 = await activityRepo.listByGoal(goal.id, { limit: 3, cursor: page1.nextCursor! }, t.db)
        expect(page2.items.map((i) => i.type)).toEqual(['change'])
        expect(page2.items[0]?.occurredAt).toEqual(at('2026-11-20T00:00:00Z'))
        expect(page2.nextCursor).toBeNull()
    })

    it('breaks ties on identical timestamps without skipping or repeating items', async () => {
        const goal = await newGoal()
        const same = at('2026-11-25T00:00:00Z')
        for (let i = 0; i < 5; i++) {
            await progressRepo.insert(
                { goalId: goal.id, userId: user.id, kind: 'progress', summary: `p${i}`, occurredAt: same },
                t.db,
            )
        }
        const seen: string[] = []
        let cursor: Awaited<ReturnType<typeof activityRepo.listByGoal>>['nextCursor'] = null
        do {
            const page = await activityRepo.listByGoal(goal.id, { limit: 2, ...(cursor ? { cursor } : {}) }, t.db)
            seen.push(...page.items.map((i) => i.id))
            cursor = page.nextCursor
        } while (cursor)
        expect(seen).toHaveLength(5)
        expect(new Set(seen).size).toBe(5)
    })
})
