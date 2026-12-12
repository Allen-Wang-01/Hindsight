import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const goalService = await import('../../services/goalService.js')
const trackingService = await import('../../services/trackingService.js')
const goalRepo = await import('../../repositories/goalRepository.js')
const milestoneRepo = await import('../../repositories/milestoneRepository.js')
const progressRepo = await import('../../repositories/progressEventRepository.js')
const blockerRepo = await import('../../repositories/blockerRepository.js')
const { shiftGoalTimes } = await import('../../repositories/goalTimeShiftRepository.js')

const NOW = new Date('2026-12-12T10:00:00Z')
const DAY_MS = 86_400_000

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
    setClockForTests(() => NOW)
})

afterEach(() => {
    resetClock()
})

describe('shiftGoalTimes', () => {
    it('moves the goal and its child rows back and bumps the version', async () => {
        const opts = { db: t.db }
        const goal = await goalService.createGoal(
            user.id,
            {
                type: 'learning',
                title: 'JLPT N3',
                dueDate: '2027-07-05',
                milestones: [{ title: 'Grammar', dueDate: '2027-01-31' }],
                todos: [{ title: 'Lesson 1', dueDate: '2026-12-15' }],
            },
            opts,
        )
        await trackingService.recordProgress(user.id, goal.id, { summary: 'Did lesson 1' }, opts)
        await trackingService.reportBlocker(user.id, goal.id, { title: 'Te-form' }, opts)
        const other = await goalService.createGoal(user.id, { type: 'project', title: 'Website' }, opts)
        const before = await goalRepo.findById(user.id, goal.id, t.db)

        const shifted = await shiftGoalTimes(goal.id, 10, t.db)

        expect(shifted).toMatchObject({ milestones: 1, todos: 1, progressEvents: 1, blockers: 1 })
        const after = await goalRepo.findById(user.id, goal.id, t.db)
        expect(after?.createdAt.getTime()).toBe(NOW.getTime() - 10 * DAY_MS)
        expect(after?.dueDate).toBe('2027-06-25')
        expect(after?.version).toBe((before?.version ?? 0) + 1)

        const [milestone] = await milestoneRepo.listByGoal(goal.id, t.db)
        expect(milestone?.dueDate).toBe('2027-01-21')
        expect((await progressRepo.lastOccurredAt(goal.id, t.db))?.getTime()).toBe(NOW.getTime() - 10 * DAY_MS)
        const [blocker] = await blockerRepo.listByGoal(goal.id, {}, t.db)
        expect(blocker?.lastSeenAt.getTime()).toBe(NOW.getTime() - 10 * DAY_MS)

        const untouched = await goalRepo.findById(user.id, other.id, t.db)
        expect(untouched?.createdAt.getTime()).toBe(NOW.getTime())
    })
})
