import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

// Wrap writes so a test can make them fail once.
vi.mock('../../repositories/memoryChangeRepository.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../repositories/memoryChangeRepository.js')>()
    return { ...actual, insertMany: vi.fn(actual.insertMany) }
})
vi.mock('../../repositories/progressEventRepository.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../repositories/progressEventRepository.js')>()
    return { ...actual, insert: vi.fn(actual.insert) }
})

const service = await import('../../services/goalService.js')
const changeRepo = await import('../../repositories/memoryChangeRepository.js')
const progressRepo = await import('../../repositories/progressEventRepository.js')
const goalRepo = await import('../../repositories/goalRepository.js')
const milestoneRepo = await import('../../repositories/milestoneRepository.js')
const todoRepo = await import('../../repositories/todoRepository.js')
const { DomainValidationError, NotFoundError } = await import('../../services/errors.js')

const NOW = new Date('2026-11-27T10:00:00Z')

let t: TestDb
let user: User
let opts: { db: TestDb['db'] }

beforeAll(async () => {
    t = await createTestDb()
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
    opts = { db: t.db }
    // Each now() call advances one second, so separate mutations get distinct times.
    let ticks = 0
    setClockForTests(() => new Date(NOW.getTime() + ticks++ * 1000))
})

afterEach(() => {
    resetClock()
})

async function changesOf(goalId: string) {
    return (await changeRepo.listByGoal(goalId, { limit: 100 }, t.db)).reverse()
}

async function newGoal() {
    return service.createGoal(user.id, { type: 'learning', title: '  JLPT N3 ', dueDate: '2027-07-05' }, opts)
}

describe('createGoal', () => {
    it('creates a goal at version 1 with a create change carrying the source', async () => {
        const goal = await service.createGoal(
            user.id,
            { type: 'project', title: ' Ship v1 ', motivation: '  ', baseline: 'none yet' },
            { ...opts, source: { sessionId: 's1', runId: 'r1' } },
        )
        expect(goal).toMatchObject({ title: 'Ship v1', motivation: null, baseline: 'none yet', version: 1 })

        const [change] = await changesOf(goal.id)
        expect(change).toMatchObject({
            entity: 'goal',
            kind: 'create',
            status: 'applied',
            occurredAt: NOW,
            sourceSessionId: 's1',
            sourceRunId: 'r1',
        })
        expect(change?.newValue).toMatchObject({ type: 'project', title: 'Ship v1' })
    })

    it('rejects an invalid type, empty title or bad date', async () => {
        await expect(service.createGoal(user.id, { type: 'habit', title: 'x' }, opts)).rejects.toMatchObject({
            code: 'invalid_type',
        })
        await expect(service.createGoal(user.id, { type: 'learning', title: '  ' }, opts)).rejects.toMatchObject({
            code: 'invalid_title',
        })
        await expect(
            service.createGoal(user.id, { type: 'learning', title: 'x', dueDate: '2027-02-30' }, opts),
        ).rejects.toMatchObject({ code: 'invalid_date' })
    })

    it('creates initial milestones and todos in the same transaction, still at version 1', async () => {
        const goal = await service.createGoal(
            user.id,
            {
                type: 'learning',
                title: 'JLPT N3',
                milestones: [{ title: 'Grammar book' }, { title: ' Mock exam ', dueDate: '2027-06-01' }],
                todos: [
                    { title: 'Chapter 1', milestoneIndex: 0 },
                    { title: 'Buy mock exam book', milestoneIndex: 1 },
                    { title: 'Find a study buddy' },
                ],
            },
            { ...opts, source: { sessionId: 's1', runId: 'r1' } },
        )
        expect(goal.version).toBe(1)

        const milestones = await milestoneRepo.listByGoal(goal.id, t.db)
        expect(milestones.map((m) => [m.title, m.dueDate, m.position])).toEqual([
            ['Grammar book', null, 0],
            ['Mock exam', '2027-06-01', 1],
        ])
        const todos = await todoRepo.listByGoal(goal.id, {}, t.db)
        expect(todos.map((td) => [td.title, td.milestoneId, td.position])).toEqual([
            ['Chapter 1', milestones[0]!.id, 0],
            ['Buy mock exam book', milestones[1]!.id, 1],
            ['Find a study buddy', null, 2],
        ])

        const changes = await changesOf(goal.id)
        // Same occurredAt for all rows, so compare counts rather than order.
        const counts = changes.reduce<Record<string, number>>((acc, c) => {
            const key = `${c.entity}:${c.kind}`
            acc[key] = (acc[key] ?? 0) + 1
            return acc
        }, {})
        expect(counts).toEqual({ 'goal:create': 1, 'milestone:create': 2, 'todo:create': 3 })
        expect(changes.every((c) => c.sourceSessionId === 's1' && c.sourceRunId === 'r1')).toBe(true)
    })

    it('rejects a todo pointing at a missing initial milestone and writes nothing', async () => {
        await expect(
            service.createGoal(
                user.id,
                { type: 'learning', title: 'x', milestones: [{ title: 'm' }], todos: [{ title: 't', milestoneIndex: 1 }] },
                opts,
            ),
        ).rejects.toMatchObject({ code: 'invalid_reference' })
        await expect(
            service.createGoal(user.id, { type: 'learning', title: 'x', milestones: [{ title: ' ' }] }, opts),
        ).rejects.toMatchObject({ code: 'invalid_title' })
        expect(await goalRepo.listByUser(user.id, {}, t.db)).toEqual([])
    })
})

describe('updateGoal', () => {
    it('writes only changed fields, one change each, and bumps the version once', async () => {
        const goal = await newGoal()
        const updated = await service.updateGoal(
            user.id,
            goal.id,
            { title: 'JLPT N3', dueDate: '2027-12-05', motivation: 'Job hunting' },
            opts,
        )
        expect(updated).toMatchObject({ dueDate: '2027-12-05', motivation: 'Job hunting', version: 2 })

        const changes = (await changesOf(goal.id))
            .filter((c) => c.kind === 'update')
            .sort((a, b) => (a.field ?? '').localeCompare(b.field ?? ''))
        expect(changes.map((c) => [c.field, c.oldValue, c.newValue])).toEqual([
            ['dueDate', '2027-07-05', '2027-12-05'],
            ['motivation', null, 'Job hunting'],
        ])
    })

    it('does nothing when no field changes', async () => {
        const goal = await newGoal()
        const same = await service.updateGoal(user.id, goal.id, { title: 'JLPT N3' }, opts)
        expect(same.version).toBe(1)
        expect(await changesOf(goal.id)).toHaveLength(1)
    })

    it('hides goals of other users', async () => {
        const goal = await newGoal()
        const other = await insertTestUser(t.db)
        await expect(service.updateGoal(other.id, goal.id, { title: 'x' }, opts)).rejects.toBeInstanceOf(
            NotFoundError,
        )
        await expect(service.getGoal(other.id, goal.id, t.db)).rejects.toBeInstanceOf(NotFoundError)
        await expect(service.addTodo(other.id, goal.id, { title: 'x' }, opts)).rejects.toBeInstanceOf(NotFoundError)
    })
})

describe('lifecycle', () => {
    it('completes a goal and then blocks further edits', async () => {
        const goal = await newGoal()
        const done = await service.completeGoal(user.id, goal.id, opts)
        expect(done).toMatchObject({ lifecycle: 'completed', completedAt: expect.any(Date), version: 2 })

        await expect(service.updateGoal(user.id, goal.id, { title: 'x' }, opts)).rejects.toMatchObject({
            code: 'goal_not_active',
        })
        await expect(service.completeGoal(user.id, goal.id, opts)).rejects.toMatchObject({ code: 'goal_not_active' })
    })

    it('archives an active or completed goal, but not twice', async () => {
        const a = await newGoal()
        const b = await newGoal()
        await service.completeGoal(user.id, b.id, opts)

        expect((await service.archiveGoal(user.id, a.id, opts)).lifecycle).toBe('archived')
        const archivedB = await service.archiveGoal(user.id, b.id, opts)
        expect(archivedB).toMatchObject({ lifecycle: 'archived', archivedAt: expect.any(Date), version: 3 })
        await expect(service.archiveGoal(user.id, a.id, opts)).rejects.toMatchObject({
            code: 'goal_already_archived',
        })

        const last = (await changesOf(b.id)).at(-1)
        expect(last).toMatchObject({ kind: 'archive', oldValue: 'completed', newValue: 'archived' })
    })

    it('reopens a completed goal so it can be edited again', async () => {
        const goal = await newGoal()
        await service.completeGoal(user.id, goal.id, opts)
        const reopened = await service.reopenGoal(user.id, goal.id, opts)
        expect(reopened).toMatchObject({ lifecycle: 'active', completedAt: null, version: 3 })

        const edited = await service.updateGoal(user.id, goal.id, { title: 'JLPT N2' }, opts)
        expect(edited.title).toBe('JLPT N2')
        expect((await changesOf(goal.id)).find((c) => c.newValue === 'active')).toMatchObject({
            field: 'lifecycle',
            oldValue: 'completed',
        })
    })

    it('reopens an archived goal and rejects reopening an active one', async () => {
        const goal = await newGoal()
        await expect(service.reopenGoal(user.id, goal.id, opts)).rejects.toMatchObject({
            code: 'goal_already_active',
        })
        await service.archiveGoal(user.id, goal.id, opts)
        expect(await service.reopenGoal(user.id, goal.id, opts)).toMatchObject({
            lifecycle: 'active',
            archivedAt: null,
        })
    })
})

describe('milestones', () => {
    it('adds, updates and completes a milestone with a progress event', async () => {
        const goal = await newGoal()
        const m1 = await service.addMilestone(user.id, goal.id, { title: 'Grammar 1-10' }, opts)
        const m2 = await service.addMilestone(user.id, goal.id, { title: 'Grammar 11-20', dueDate: '2026-12-15' }, opts)
        expect([m1.position, m2.position]).toEqual([0, 1])

        await service.updateMilestone(user.id, goal.id, m1.id, { dueDate: '2026-11-30' }, opts)
        const done = await service.completeMilestone(user.id, goal.id, m1.id, opts)
        expect(done).toMatchObject({ status: 'done', completedAt: expect.any(Date), dueDate: '2026-11-30' })

        const [event] = await progressRepo.listByGoal(goal.id, { limit: 10 }, t.db)
        expect(event).toMatchObject({ kind: 'milestone_done', milestoneId: m1.id, occurredAt: done.completedAt })
        expect(await goalRepo.findVersion(user.id, goal.id, t.db)).toBe(5)
        // Completion is recorded as the progress event only.
        expect((await changesOf(goal.id)).some((c) => c.field === 'status')).toBe(false)
    })

    it('treats completing a done milestone as a no-op', async () => {
        const goal = await newGoal()
        const m = await service.addMilestone(user.id, goal.id, { title: 'M' }, opts)
        await service.completeMilestone(user.id, goal.id, m.id, opts)
        await service.completeMilestone(user.id, goal.id, m.id, opts)
        expect(await progressRepo.listByGoal(goal.id, { limit: 10 }, t.db)).toHaveLength(1)
        expect(await goalRepo.findVersion(user.id, goal.id, t.db)).toBe(3)
    })

    it('rejects a milestone from another goal', async () => {
        const a = await newGoal()
        const b = await newGoal()
        const m = await service.addMilestone(user.id, a.id, { title: 'M' }, opts)
        await expect(service.completeMilestone(user.id, b.id, m.id, opts)).rejects.toBeInstanceOf(NotFoundError)
        await expect(service.addTodo(user.id, b.id, { title: 't', milestoneId: m.id }, opts)).rejects.toBeInstanceOf(
            NotFoundError,
        )
    })

    it('reorders only with a full permutation', async () => {
        const goal = await newGoal()
        const ids = []
        for (const title of ['a', 'b', 'c']) ids.push((await service.addMilestone(user.id, goal.id, { title }, opts)).id)

        await expect(service.reorderMilestones(user.id, goal.id, [ids[0]!, ids[1]!], opts)).rejects.toBeInstanceOf(
            DomainValidationError,
        )
        const reordered = await service.reorderMilestones(user.id, goal.id, [ids[2]!, ids[0]!, ids[1]!], opts)
        expect(reordered.map((m) => m.title)).toEqual(['c', 'a', 'b'])
        expect((await changesOf(goal.id)).at(-1)).toMatchObject({ field: 'milestoneOrder' })
    })
})

describe('todos', () => {
    it('adds, updates, drops and reorders todos', async () => {
        const goal = await newGoal()
        const m = await service.addMilestone(user.id, goal.id, { title: 'M' }, opts)
        const a = await service.addTodo(user.id, goal.id, { title: 'Lesson 11', milestoneId: m.id }, opts)
        const b = await service.addTodo(user.id, goal.id, { title: 'Vocab 300' }, opts)

        const moved = await service.updateTodo(user.id, goal.id, a.id, { milestoneId: null, dueDate: '2026-12-01' }, opts)
        expect(moved).toMatchObject({ milestoneId: null, dueDate: '2026-12-01' })

        const dropped = await service.dropTodo(user.id, goal.id, b.id, opts)
        expect(dropped.status).toBe('dropped')
        await service.dropTodo(user.id, goal.id, b.id, opts) // no-op

        const reordered = await service.reorderTodos(user.id, goal.id, [b.id, a.id], opts)
        expect(reordered.map((x) => x.title)).toEqual(['Vocab 300', 'Lesson 11'])

        const fields = (await changesOf(goal.id)).map((c) => `${c.entity}:${c.kind}:${c.field ?? ''}`)
        expect(fields.slice(0, 4)).toEqual(['goal:create:', 'milestone:create:', 'todo:create:', 'todo:create:'])
        // Both fields come from one updateTodo call and share a timestamp.
        expect(new Set(fields.slice(4, 6))).toEqual(new Set(['todo:update:dueDate', 'todo:update:milestoneId']))
        expect(fields.slice(6)).toEqual(['todo:update:status', 'goal:update:todoOrder'])
    })
})

describe('transactions', () => {
    it('rolls back the whole mutation when a later write fails', async () => {
        const goal = await newGoal()
        vi.mocked(changeRepo.insertMany).mockRejectedValueOnce(new Error('boom'))

        await expect(service.updateGoal(user.id, goal.id, { title: 'Renamed' }, opts)).rejects.toThrow('boom')

        const reloaded = await service.getGoal(user.id, goal.id, t.db)
        expect(reloaded).toMatchObject({ title: 'JLPT N3', version: 1 })
        expect(await changesOf(goal.id)).toHaveLength(1)
    })

    it('rolls back the milestone status when its progress event fails', async () => {
        const goal = await newGoal()
        const m = await service.addMilestone(user.id, goal.id, { title: 'M' }, opts)
        vi.mocked(progressRepo.insert).mockRejectedValueOnce(new Error('boom'))

        await expect(service.completeMilestone(user.id, goal.id, m.id, opts)).rejects.toThrow('boom')
        const [reloaded] = await (await import('../../repositories/milestoneRepository.js')).listByGoal(goal.id, t.db)
        expect(reloaded).toMatchObject({ status: 'pending', completedAt: null })
        expect(await goalRepo.findVersion(user.id, goal.id, t.db)).toBe(2)
    })
})
