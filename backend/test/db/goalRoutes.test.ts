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

const { createGoalRouter } = await import('../../routes/goals.js')
const { createTrackingRouter } = await import('../../routes/tracking.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const proposals = await import('../../services/proposalService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')

/** A Wednesday; its week runs Mon 2026-11-30 to Sun 2026-12-06. */
const NOW = new Date('2026-12-02T10:00:00Z')

let t: TestDb
let user: User
let other: User
let app: express.Express
let clock = NOW

beforeAll(async () => {
    t = await createTestDb()
    app = express()
    app.use(express.json())
    app.use('/api/goals', createGoalRouter({ db: t.db }))
    app.use('/api/tracking', createTrackingRouter({ db: t.db }))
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

function get(path: string, as: User = user) {
    return request(app).get(path).set('Authorization', auth(as))
}

function patchTodo(goalId: string, todoId: string, status: unknown, as: User = user) {
    return request(app)
        .patch(`/api/goals/${goalId}/todos/${todoId}`)
        .set('Authorization', auth(as))
        .send({ status })
}

const db = () => ({ db: t.db })

describe('GET /api/goals', () => {
    it('lists goal cards with status, progress, next step and blockers', async () => {
        const goal = await goals.createGoal(
            user.id,
            {
                type: 'learning',
                title: 'JLPT N3',
                milestones: [{ title: 'Grammar' }, { title: 'Vocabulary' }],
                todos: [{ title: 'Chapter 1', milestoneIndex: 0 }],
            },
            db(),
        )
        const grammar = (await t.db.query.milestones.findMany()).find((m) => m.title === 'Grammar')!
        await goals.completeMilestone(user.id, goal.id, grammar.id, db())
        await tracking.recordProgress(user.id, goal.id, { summary: 'Read chapter 1' }, db())
        await tracking.reportBlocker(user.id, goal.id, { title: 'No time' }, db())
        await goals.createGoal(other.id, { type: 'project', title: 'Not mine' }, db())

        const res = await get('/api/goals')
        expect(res.status).toBe(200)
        expect(res.body.goals).toHaveLength(1)
        const card = res.body.goals[0]
        expect(card.goal).toMatchObject({ id: goal.id, title: 'JLPT N3' })
        expect(card.status.status).toBe('in_progress')
        expect(card.milestoneProgress).toEqual({ done: 1, total: 2 })
        expect(card.nextStep).toMatchObject({ kind: 'todo', todo: { title: 'Chapter 1' } })
        expect(card.lastProgressAt).toBe(NOW.toISOString())
        expect(card.openBlockerCount).toBe(1)
    })

    it('filters by lifecycle and rejects an unknown one', async () => {
        const goal = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, db())
        await goals.archiveGoal(user.id, goal.id, db())

        expect((await get('/api/goals')).body.goals).toEqual([])
        expect((await get('/api/goals?lifecycle=archived')).body.goals[0].goal.id).toBe(goal.id)
        expect((await get('/api/goals?lifecycle=deleted')).status).toBe(400)
    })

    it('requires authentication', async () => {
        expect((await request(app).get('/api/goals')).status).toBe(401)
    })
})

describe('GET /api/goals/:goalId', () => {
    it('returns the dossier plus completed todos', async () => {
        const goal = await goals.createGoal(
            user.id,
            { type: 'project', title: 'Ship v1', todos: [{ title: 'Write spec' }, { title: 'Build it' }] },
            db(),
        )
        const spec = (await t.db.query.todos.findMany()).find((todo) => todo.title === 'Write spec')!
        await tracking.completeTodo(user.id, goal.id, spec.id, db())

        const res = await get(`/api/goals/${goal.id}`)
        expect(res.status).toBe(200)
        expect(res.body.goal.id).toBe(goal.id)
        expect(res.body.version).toBeGreaterThan(1)
        expect(res.body.openTodos.map((todo: { title: string }) => todo.title)).toEqual(['Build it'])
        expect(res.body.doneTodos.map((todo: { title: string }) => todo.title)).toEqual(['Write spec'])
    })

    it("returns 404 for another user's goal", async () => {
        const goal = await goals.createGoal(other.id, { type: 'project', title: 'Not mine' }, db())
        expect((await get(`/api/goals/${goal.id}`)).status).toBe(404)
        expect((await get(`/api/goals/${goal.id}/activity`)).status).toBe(404)
    })
})

describe('GET /api/goals/:goalId/activity', () => {
    it('pages through activity with an opaque cursor', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, db())
        for (let i = 1; i <= 3; i++) {
            clock = new Date(NOW.getTime() + i * 60_000)
            await tracking.recordProgress(user.id, goal.id, { summary: `Step ${i}` }, db())
        }

        const first = await get(`/api/goals/${goal.id}/activity?limit=2`)
        expect(first.status).toBe(200)
        expect(first.body.items.map((i: { event: { summary: string } }) => i.event.summary)).toEqual(['Step 3', 'Step 2'])
        expect(typeof first.body.nextCursor).toBe('string')

        const second = await get(`/api/goals/${goal.id}/activity?limit=2&cursor=${first.body.nextCursor}`)
        const summaries = second.body.items
            .filter((i: { type: string }) => i.type === 'progress')
            .map((i: { event: { summary: string } }) => i.event.summary)
        expect(summaries).toEqual(['Step 1'])
    })

    it('rejects a malformed cursor', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, db())
        expect((await get(`/api/goals/${goal.id}/activity?cursor=garbage`)).status).toBe(400)
    })
})

describe('GET /api/goals/:goalId/memory', () => {
    it('returns the dossier text the agent reads and every proposal with its conversation title', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, db())
        const session = await sessionRepo.insert({ userId: user.id, title: 'Planning' }, t.db)
        const proposal = await proposals.propose(user.id, goal.id, [{ op: 'complete_goal' }], {
            source: { sessionId: session.id, runId: 'r1' },
            db: t.db,
        })

        const res = await get(`/api/goals/${goal.id}/memory`)
        expect(res.status).toBe(200)
        expect(res.body.version).toBe(1)
        expect(res.body.rendered).toContain(`Goal ${goal.id} (version 1)`)
        expect(res.body.proposals).toEqual([
            expect.objectContaining({ id: proposal!.id, status: 'pending', changes: ['mark the goal completed'] }),
        ])
        expect(res.body.sessionTitles).toEqual({ [session.id]: 'Planning' })

        expect((await get(`/api/goals/${goal.id}/memory`, other)).status).toBe(404)
    })

    it('pages through applied changes with their conversation titles', async () => {
        const session = await sessionRepo.insert({ userId: user.id, title: 'Planning' }, t.db)
        const source = { sessionId: session.id, runId: 'r1' }
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { ...db(), source })
        clock = new Date(NOW.getTime() + 60_000)
        await goals.updateGoal(user.id, goal.id, { baseline: 'N4' }, db())
        clock = new Date(NOW.getTime() + 120_000)
        await goals.updateGoal(user.id, goal.id, { baseline: 'N5' }, { ...db(), correction: true })

        const first = await get(`/api/goals/${goal.id}/memory/changes?limit=2`)
        expect(first.status).toBe(200)
        expect(first.body.items.map((c: { kind: string }) => c.kind)).toEqual(['correction', 'update'])
        expect(first.body.nextCursor).toEqual(expect.any(String))

        const second = await get(`/api/goals/${goal.id}/memory/changes?limit=2&cursor=${first.body.nextCursor}`)
        expect(second.body.items.map((c: { kind: string }) => c.kind)).toEqual(['create'])
        expect(second.body.nextCursor).toBeNull()
        expect(second.body.sessionTitles).toEqual({ [session.id]: 'Planning' })

        expect((await get(`/api/goals/${goal.id}/memory/changes?cursor=bad`)).status).toBe(400)
        expect((await get(`/api/goals/${goal.id}/memory/changes`, other)).status).toBe(404)
    })
})

describe('PATCH /api/goals/:goalId/todos/:todoId', () => {
    async function goalWithTodo() {
        const goal = await goals.createGoal(
            user.id,
            { type: 'project', title: 'Ship v1', todos: [{ title: 'Write spec' }] },
            db(),
        )
        const [todo] = await t.db.query.todos.findMany()
        return { goal, todo: todo! }
    }

    it('checks a todo off as a panel write and logs a progress event', async () => {
        const { goal, todo } = await goalWithTodo()

        const res = await patchTodo(goal.id, todo.id, 'done')
        expect(res.status).toBe(200)
        expect(res.body.todo).toMatchObject({ id: todo.id, status: 'done' })

        const activity = await get(`/api/goals/${goal.id}/activity`)
        const done = activity.body.items.find((i: { type: string }) => i.type === 'progress')
        expect(done.event).toMatchObject({ kind: 'todo_done', todoId: todo.id, sourceSessionId: null, sourceRunId: null })
    })

    it('unchecks a todo and removes its progress event', async () => {
        const { goal, todo } = await goalWithTodo()
        await patchTodo(goal.id, todo.id, 'done')

        const res = await patchTodo(goal.id, todo.id, 'open')
        expect(res.body.todo.status).toBe('open')
        const activity = await get(`/api/goals/${goal.id}/activity`)
        expect(activity.body.items.some((i: { type: string }) => i.type === 'progress')).toBe(false)
    })

    it('rejects a bad status, an unknown todo, a goal that is not active and other users', async () => {
        const { goal, todo } = await goalWithTodo()
        expect((await patchTodo(goal.id, todo.id, 'dropped')).status).toBe(400)
        expect((await patchTodo(goal.id, 'missing', 'done')).status).toBe(404)
        expect((await patchTodo(goal.id, todo.id, 'done', other)).status).toBe(404)

        await goals.archiveGoal(user.id, goal.id, db())
        const archived = await patchTodo(goal.id, todo.id, 'done')
        expect(archived.status).toBe(400)
        expect(archived.body.code).toBe('goal_not_active')
    })
})

describe('GET /api/tracking/week', () => {
    it('collects this week across active goals only', async () => {
        const goal = await goals.createGoal(
            user.id,
            {
                type: 'learning',
                title: 'JLPT N3',
                milestones: [
                    { title: 'Overdue milestone', dueDate: '2026-11-28' },
                    { title: 'Soon milestone', dueDate: '2026-12-10' },
                    { title: 'Far milestone', dueDate: '2026-12-30' },
                    { title: 'Undated milestone' },
                ],
                todos: [
                    { title: 'Due this week', dueDate: '2026-12-04' },
                    { title: 'Overdue', dueDate: '2026-11-20' },
                    { title: 'Next week', dueDate: '2026-12-10' },
                    { title: 'Undated' },
                    { title: 'Undated done this week' },
                    { title: 'Undated done last week' },
                    { title: 'Done this week', dueDate: '2026-12-01' },
                    { title: 'Done last week', dueDate: '2026-11-25' },
                ],
            },
            db(),
        )
        const todos = await t.db.query.todos.findMany()
        const byTitle = (title: string) => todos.find((todo) => todo.title === title)!

        clock = new Date('2026-11-27T10:00:00Z')
        await tracking.completeTodo(user.id, goal.id, byTitle('Done last week').id, db())
        await tracking.completeTodo(user.id, goal.id, byTitle('Undated done last week').id, db())
        await tracking.recordProgress(user.id, goal.id, { summary: 'Last week' }, db())
        clock = NOW
        await tracking.completeTodo(user.id, goal.id, byTitle('Done this week').id, db())
        await tracking.completeTodo(user.id, goal.id, byTitle('Undated done this week').id, db())
        await tracking.recordProgress(user.id, goal.id, { summary: 'This week' }, db())

        const archived = await goals.createGoal(
            user.id,
            { type: 'project', title: 'Archived', todos: [{ title: 'Hidden', dueDate: '2026-12-03' }] },
            db(),
        )
        await goals.archiveGoal(user.id, archived.id, db())
        await goals.createGoal(
            other.id,
            { type: 'project', title: 'Not mine', todos: [{ title: 'Not mine either', dueDate: '2026-12-03' }] },
            db(),
        )

        const res = await get('/api/tracking/week')
        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({ weekStart: '2026-11-30', weekEnd: '2026-12-06', today: '2026-12-02' })

        expect(res.body.todos.map((row: { todo: { title: string } }) => row.todo.title)).toEqual([
            'Overdue',
            'Done this week',
            'Due this week',
        ])
        expect(res.body.todos[0].goal).toEqual({ id: goal.id, title: 'JLPT N3' })
        expect(res.body.undatedTodos.map((row: { todo: { title: string } }) => row.todo.title).sort()).toEqual([
            'Undated',
            'Undated done this week',
        ])

        expect(
            res.body.upcomingMilestones.map((row: { milestone: { title: string }; daysUntilDue: number }) => [
                row.milestone.title,
                row.daysUntilDue,
            ]),
        ).toEqual([
            ['Overdue milestone', -4],
            ['Soon milestone', 8],
        ])

        expect(res.body.goals).toHaveLength(1)
        // This week: two todo_done events and one progress event.
        expect(res.body.goals[0]).toMatchObject({ goal: { id: goal.id, type: 'learning' }, progressThisWeek: 3 })
    })

    it('counts the week from Monday 00:00 UTC to Sunday', async () => {
        clock = new Date('2026-12-06T23:59:00Z')
        const sunday = await get('/api/tracking/week')
        expect(sunday.body).toMatchObject({ weekStart: '2026-11-30', weekEnd: '2026-12-06' })

        clock = new Date('2026-12-07T00:00:00Z')
        const monday = await get('/api/tracking/week')
        expect(monday.body).toMatchObject({ weekStart: '2026-12-07', weekEnd: '2026-12-13' })
    })
})
