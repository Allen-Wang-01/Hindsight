import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Goal, User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

vi.mock('../../repositories/progressEventRepository.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../repositories/progressEventRepository.js')>()
    return { ...actual, insert: vi.fn(actual.insert) }
})

const tracking = await import('../../services/trackingService.js')
const goals = await import('../../services/goalService.js')
const progressRepo = await import('../../repositories/progressEventRepository.js')
const todoRepo = await import('../../repositories/todoRepository.js')
const goalRepo = await import('../../repositories/goalRepository.js')
const { NotFoundError } = await import('../../services/errors.js')

const NOW = new Date('2026-11-27T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000

let t: TestDb
let user: User
let goal: Goal
let opts: { db: TestDb['db'] }
let clock: Date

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
    // Each now() call advances one second; tests can jump with advanceDays().
    clock = new Date(NOW.getTime() - 30 * DAY)
    setClockForTests(() => {
        clock = new Date(clock.getTime() + 1000)
        return clock
    })
    goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, opts)
})

afterEach(() => {
    resetClock()
})

function advanceDays(n: number) {
    clock = new Date(clock.getTime() + n * DAY)
}

const version = () => goalRepo.findVersion(user.id, goal.id, t.db)

describe('recordProgress', () => {
    it('writes a progress event with source and bumps the version', async () => {
        const event = await tracking.recordProgress(
            user.id,
            goal.id,
            { summary: ' Reviewed lesson 11 ', details: { minutes: 40 } },
            { ...opts, source: { sessionId: 's1', runId: 'r1' } },
        )
        expect(event).toMatchObject({
            kind: 'progress',
            summary: 'Reviewed lesson 11',
            details: { minutes: 40 },
            sourceSessionId: 's1',
            sourceRunId: 'r1',
        })
        expect(await version()).toBe(2)
    })

    it('accepts a past occurredAt but rejects the future', async () => {
        const yesterday = new Date(clock.getTime() - DAY)
        const event = await tracking.recordProgress(user.id, goal.id, { summary: 'x', occurredAt: yesterday }, opts)
        expect(event.occurredAt).toEqual(yesterday)

        const tomorrow = new Date(clock.getTime() + DAY)
        await expect(
            tracking.recordProgress(user.id, goal.id, { summary: 'x', occurredAt: tomorrow }, opts),
        ).rejects.toMatchObject({ code: 'invalid_date' })
    })

    it('rejects progress on a completed goal or another user', async () => {
        const other = await insertTestUser(t.db)
        await expect(tracking.recordProgress(other.id, goal.id, { summary: 'x' }, opts)).rejects.toBeInstanceOf(
            NotFoundError,
        )
        await goals.completeGoal(user.id, goal.id, opts)
        await expect(tracking.recordProgress(user.id, goal.id, { summary: 'x' }, opts)).rejects.toMatchObject({
            code: 'goal_not_active',
        })
    })
})

describe('todos', () => {
    it('checks off a todo with one todo_done event, and unchecking removes it', async () => {
        const todo = await goals.addTodo(user.id, goal.id, { title: 'Lesson 11' }, opts)

        const done = await tracking.completeTodo(user.id, goal.id, todo.id, opts)
        expect(done).toMatchObject({ status: 'done', completedAt: expect.any(Date) })
        await tracking.completeTodo(user.id, goal.id, todo.id, opts) // no-op
        const events = await progressRepo.listByGoal(goal.id, { limit: 10 }, t.db)
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({ kind: 'todo_done', todoId: todo.id, summary: 'Completed todo: Lesson 11' })

        const reopened = await tracking.reopenTodo(user.id, goal.id, todo.id, opts)
        expect(reopened).toMatchObject({ status: 'open', completedAt: null })
        expect(await progressRepo.listByGoal(goal.id, { limit: 10 }, t.db)).toEqual([])
    })

    it('reopens a dropped todo but refuses to complete one', async () => {
        const todo = await goals.addTodo(user.id, goal.id, { title: 'x' }, opts)
        await goals.dropTodo(user.id, goal.id, todo.id, opts)
        await expect(tracking.completeTodo(user.id, goal.id, todo.id, opts)).rejects.toMatchObject({
            code: 'todo_not_open',
        })
        expect((await tracking.reopenTodo(user.id, goal.id, todo.id, opts)).status).toBe('open')
    })

    it('keeps the todo open when its progress event fails', async () => {
        const todo = await goals.addTodo(user.id, goal.id, { title: 'x' }, opts)
        const before = await version()
        vi.mocked(progressRepo.insert).mockRejectedValueOnce(new Error('boom'))

        await expect(tracking.completeTodo(user.id, goal.id, todo.id, opts)).rejects.toThrow('boom')
        expect(await todoRepo.findById(goal.id, todo.id, t.db)).toMatchObject({ status: 'open', completedAt: null })
        expect(await version()).toBe(before)
    })
})

describe('blockers', () => {
    it('creates a blocker, counts repeats, resolves and reopens on recurrence', async () => {
        const created = await tracking.reportBlocker(user.id, goal.id, { title: 'Listening speed' }, opts)
        expect(created).toMatchObject({ status: 'open', occurrenceCount: 1 })

        const again = await tracking.reportBlocker(user.id, goal.id, { blockerId: created.id }, opts)
        expect(again.occurrenceCount).toBe(2)

        const resolved = await tracking.resolveBlocker(user.id, goal.id, created.id, opts)
        expect(resolved).toMatchObject({ status: 'resolved', resolvedAt: expect.any(Date) })
        await tracking.resolveBlocker(user.id, goal.id, created.id, opts) // no-op

        const recurred = await tracking.reportBlocker(user.id, goal.id, { blockerId: created.id }, opts)
        expect(recurred).toMatchObject({ status: 'open', occurrenceCount: 3, resolvedAt: null })
        // create + 2 repeats + resolve + reopen (resolve no-op skipped)
        expect(await version()).toBe(5)
    })

    it('rejects a blocker from another goal', async () => {
        const otherGoal = await goals.createGoal(user.id, { type: 'project', title: 'Other' }, opts)
        const blocker = await tracking.reportBlocker(user.id, otherGoal.id, { title: 'b' }, opts)
        await expect(
            tracking.reportBlocker(user.id, goal.id, { blockerId: blocker.id }, opts),
        ).rejects.toBeInstanceOf(NotFoundError)
    })
})

describe('getActivity', () => {
    it('lists each action once, newest first, and pages through', async () => {
        const m = await goals.addMilestone(user.id, goal.id, { title: 'M' }, opts)
        const todo = await goals.addTodo(user.id, goal.id, { title: 'T' }, opts)
        await tracking.completeTodo(user.id, goal.id, todo.id, opts)
        await goals.completeMilestone(user.id, goal.id, m.id, opts)
        await tracking.recordProgress(user.id, goal.id, { summary: 'Studied' }, opts)

        const page = await tracking.getActivity(user.id, goal.id, { limit: 3 }, t.db)
        expect(page.items.map((i) => (i.type === 'progress' ? i.event.kind : `${i.change.entity}:${i.change.kind}`))).toEqual([
            'progress',
            'milestone_done',
            'todo_done',
        ])
        const rest = await tracking.getActivity(user.id, goal.id, { limit: 3, cursor: page.nextCursor! }, t.db)
        expect(rest.items.map((i) => (i.type === 'change' ? `${i.change.entity}:${i.change.kind}` : i.event.kind))).toEqual([
            'todo:create',
            'milestone:create',
            'goal:create',
        ])
        expect(rest.nextCursor).toBeNull()
    })

    it('clamps the limit and hides other users goals', async () => {
        await expect(tracking.getActivity('someone-else', goal.id, {}, t.db)).rejects.toBeInstanceOf(NotFoundError)
        const page = await tracking.getActivity(user.id, goal.id, { limit: 0 }, t.db)
        expect(page.items).toHaveLength(1)
    })
})

describe('getStatus', () => {
    it('goes from in_progress to stalled and back with progress', async () => {
        expect((await tracking.getStatus(user.id, goal.id, t.db)).status).toBe('in_progress')

        advanceDays(8)
        const stalled = await tracking.getStatus(user.id, goal.id, t.db)
        expect(stalled.status).toBe('stalled')
        expect(stalled.reasons[0]).toMatchObject({ code: 'idle', since: 'created' })

        await tracking.recordProgress(user.id, goal.id, { summary: 'Back at it' }, opts)
        expect((await tracking.getStatus(user.id, goal.id, t.db)).status).toBe('in_progress')
    })

    it('reports off_track for an overdue milestone', async () => {
        const due = new Date(clock.getTime() + 2 * DAY).toISOString().slice(0, 10)
        await goals.addMilestone(user.id, goal.id, { title: 'M', dueDate: due }, opts)
        advanceDays(3)
        const result = await tracking.getStatus(user.id, goal.id, t.db)
        expect(result).toMatchObject({ status: 'off_track', reasons: [{ code: 'milestone_overdue', daysOverdue: 1 }] })
    })
})
