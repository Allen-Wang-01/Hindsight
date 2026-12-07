import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Goal, User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const dossiers = await import('../../services/dossierService.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const { NotFoundError } = await import('../../services/errors.js')

const START = new Date('2026-11-01T10:00:00Z')

let t: TestDb
let user: User
let goal: Goal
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
    let ticks = 0
    setClockForTests(() => new Date(START.getTime() + ticks++ * 1000))
    goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, opts)
})

afterEach(() => {
    resetClock()
})

describe('getDossier', () => {
    it('assembles the full current state of a goal', async () => {
        const m1 = await goals.addMilestone(user.id, goal.id, { title: 'Grammar 1-10' }, opts)
        await goals.addMilestone(user.id, goal.id, { title: 'Grammar 11-20', dueDate: '2026-12-15' }, opts)
        await goals.completeMilestone(user.id, goal.id, m1.id, opts)

        const t1 = await goals.addTodo(user.id, goal.id, { title: 'Lesson 11' }, opts)
        const t2 = await goals.addTodo(user.id, goal.id, { title: 'Vocab 300' }, opts)
        const t3 = await goals.addTodo(user.id, goal.id, { title: 'Old task' }, opts)
        await tracking.completeTodo(user.id, goal.id, t1.id, opts)
        await goals.dropTodo(user.id, goal.id, t3.id, opts)

        const b1 = await tracking.reportBlocker(user.id, goal.id, { title: 'Listening speed' }, opts)
        const b2 = await tracking.reportBlocker(user.id, goal.id, { title: 'Kanji' }, opts)
        await tracking.resolveBlocker(user.id, goal.id, b2.id, opts)
        await tracking.recordProgress(user.id, goal.id, { summary: 'Shadowing 20 min' }, opts)

        const d = await dossiers.getDossier(user.id, goal.id, t.db)
        expect(d.goal.id).toBe(goal.id)
        expect(d.version).toBe(d.goal.version)
        expect(d.status.status).toBe('in_progress')
        expect(d.milestoneProgress).toEqual({ done: 1, total: 2 })
        expect(d.openTodos.map((x) => x.id)).toEqual([t2.id])
        expect(d.openBlockers.map((x) => x.id)).toEqual([b1.id])
        expect(d.recentProgress.map((e) => e.kind)).toEqual(['progress', 'todo_done', 'milestone_done'])
        expect(d.nextStep).toMatchObject({ kind: 'todo', todo: { id: t2.id } })
    })

    it('reflects writes through the version', async () => {
        const before = await dossiers.getDossier(user.id, goal.id, t.db)
        expect(await dossiers.getDossierVersion(user.id, goal.id, t.db)).toBe(before.version)

        await tracking.recordProgress(user.id, goal.id, { summary: 'x' }, opts)
        const after = await dossiers.getDossierVersion(user.id, goal.id, t.db)
        expect(after).toBe(before.version + 1)
        expect((await dossiers.getDossier(user.id, goal.id, t.db)).version).toBe(after)
    })

    it('limits recent progress', async () => {
        for (let i = 0; i < dossiers.RECENT_PROGRESS_LIMIT + 3; i++) {
            await tracking.recordProgress(user.id, goal.id, { summary: `p${i}` }, opts)
        }
        const d = await dossiers.getDossier(user.id, goal.id, t.db)
        expect(d.recentProgress).toHaveLength(dossiers.RECENT_PROGRESS_LIMIT)
        expect(d.recentProgress[0]?.summary).toBe(`p${dossiers.RECENT_PROGRESS_LIMIT + 2}`)
    })

    it('hides goals of other users', async () => {
        const other = await insertTestUser(t.db)
        await expect(dossiers.getDossier(other.id, goal.id, t.db)).rejects.toBeInstanceOf(NotFoundError)
        await expect(dossiers.getDossierVersion(other.id, goal.id, t.db)).rejects.toBeInstanceOf(NotFoundError)
    })
})

describe('listGoalCards', () => {
    it('matches each goal dossier, newest goal first', async () => {
        const m = await goals.addMilestone(user.id, goal.id, { title: 'Grammar' }, opts)
        await goals.addMilestone(user.id, goal.id, { title: 'Mock exams' }, opts)
        await goals.completeMilestone(user.id, goal.id, m.id, opts)
        await goals.addTodo(user.id, goal.id, { title: 'Lesson 1' }, opts)
        await tracking.reportBlocker(user.id, goal.id, { title: 'Kanji' }, opts)

        const second = await goals.createGoal(user.id, { type: 'project', title: 'Side project' }, opts)
        const todo = await goals.addTodo(user.id, second.id, { title: 'Write spec' }, opts)
        await tracking.recordProgress(user.id, second.id, { summary: 'Sketched the idea' }, opts)
        const empty = await goals.createGoal(user.id, { type: 'learning', title: 'Empty' }, opts)

        const other = await insertTestUser(t.db)
        await goals.createGoal(other.id, { type: 'learning', title: 'Not mine' }, opts)

        const cards = await dossiers.listGoalCards(user.id, { lifecycle: 'active' }, t.db)
        expect(cards.map((c) => c.goal.id)).toEqual([empty.id, second.id, goal.id])

        for (const card of cards) {
            const d = await dossiers.getDossier(user.id, card.goal.id, t.db)
            expect(card.goal).toEqual(d.goal)
            expect(card.status.status).toBe(d.status.status)
            expect(card.milestoneProgress).toEqual(d.milestoneProgress)
            expect(card.nextStep).toEqual(d.nextStep)
            expect(card.lastProgressAt).toEqual(d.lastProgressAt)
            expect(card.openBlockerCount).toBe(d.openBlockers.length)
        }
        expect(cards[1]?.nextStep).toMatchObject({ kind: 'todo', todo: { id: todo.id } })
        expect(cards[2]?.milestoneProgress).toEqual({ done: 1, total: 2 })
        expect(cards[2]?.openBlockerCount).toBe(1)
        expect(cards[0]).toMatchObject({ lastProgressAt: null, nextStep: null, openBlockerCount: 0 })
    })

    it('returns no cards when the user has no goals', async () => {
        const other = await insertTestUser(t.db)
        expect(await dossiers.listGoalCards(other.id, {}, t.db)).toEqual([])
    })
})

describe('pickNextStep', () => {
    it('falls back to the first pending milestone, then null', async () => {
        const m = await goals.addMilestone(user.id, goal.id, { title: 'M' }, opts)
        let d = await dossiers.getDossier(user.id, goal.id, t.db)
        expect(d.nextStep).toMatchObject({ kind: 'milestone', milestone: { id: m.id } })

        await goals.completeMilestone(user.id, goal.id, m.id, opts)
        d = await dossiers.getDossier(user.id, goal.id, t.db)
        expect(d.nextStep).toBeNull()
    })
})
