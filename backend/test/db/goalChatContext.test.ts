import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { loadActiveGoals, ACTIVE_GOALS_LIMIT } = await import('../../agent/context/activeGoals.js')
const { refreshWorkingSet } = await import('../../agent/context/workingSet.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')

const START = new Date('2026-11-01T10:00:00Z')

let t: TestDb
let user: User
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
    clock = START
    // Advances one second per call; tests jump ahead by reassigning `clock`.
    setClockForTests(() => {
        clock = new Date(clock.getTime() + 1000)
        return clock
    })
})

afterEach(() => {
    resetClock()
})

describe('loadActiveGoals', () => {
    it("lists only the user's active goals, newest first, with status and open blockers", async () => {
        const older = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, opts)
        const newer = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, opts)
        const done = await goals.createGoal(user.id, { type: 'project', title: 'Old project' }, opts)
        await goals.completeGoal(user.id, done.id, opts)
        const other = await insertTestUser(t.db)
        await goals.createGoal(other.id, { type: 'learning', title: 'Not mine' }, opts)

        const blocker = await tracking.reportBlocker(user.id, older.id, { title: 'Tired after work' }, opts)
        await tracking.reportBlocker(user.id, older.id, { title: 'Fixed already' }, opts).then((b) =>
            tracking.resolveBlocker(user.id, older.id, b.id, opts),
        )

        clock = new Date('2026-11-10T10:00:00Z')
        const context = await loadActiveGoals(user.id, t.db)

        expect(context.totalActive).toBe(2)
        expect(context.goals.map((g) => g.goalId)).toEqual([newer.id, older.id])
        expect(context.goals[1]).toMatchObject({ openBlockers: [blocker.title] })
        expect(context.goals[1]?.status.status).toBe('stalled')
        expect(context.text).toContain(`- ${older.id} "JLPT N3" (learning) · stalled: no progress since the goal was created`)
        expect(context.text).not.toContain('Fixed already')
        expect(context.text).not.toContain('Not mine')
    })

    it(`stops at ${ACTIVE_GOALS_LIMIT} goals and says how many are left out`, async () => {
        for (let i = 0; i < ACTIVE_GOALS_LIMIT + 2; i++) {
            await goals.createGoal(user.id, { type: 'learning', title: `Goal ${i}` }, opts)
        }
        const context = await loadActiveGoals(user.id, t.db)
        expect(context.goals).toHaveLength(ACTIVE_GOALS_LIMIT)
        expect(context.text).toContain('...and 2 more active goals not listed')
    })
})

describe('refreshWorkingSet', () => {
    it('keeps unchanged entries as they are, re-renders changed ones, drops unknown ones, and keeps order', async () => {
        const g1 = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, opts)
        const g2 = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, opts)
        const other = await insertTestUser(t.db)
        const theirs = await goals.createGoal(other.id, { type: 'learning', title: 'Theirs' }, opts)

        const unchanged = { goalId: g1.id, version: 1, rendered: 'cached g1' }
        const entries = [
            unchanged,
            { goalId: theirs.id, version: 1, rendered: 'not visible to this user' },
            { goalId: g2.id, version: 1, rendered: 'stale g2' },
        ]
        await tracking.recordProgress(user.id, g2.id, { summary: 'Wrote the README' }, opts)

        const result = await refreshWorkingSet(user.id, entries, t.db)

        expect(result.entries.map((e) => e.goalId)).toEqual([g1.id, g2.id])
        expect(result.entries[0]).toBe(unchanged)
        expect(result.entries[1]).toMatchObject({ goalId: g2.id, version: 2 })
        expect(result.entries[1]?.rendered).toContain('Wrote the README')
        expect(result.refreshed).toEqual([g2.id])
        expect(result.dropped).toEqual([theirs.id])
    })
})
