import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const service = await import('../../services/proposalService.js')
const goalService = await import('../../services/goalService.js')
const goalRepo = await import('../../repositories/goalRepository.js')
const milestoneRepo = await import('../../repositories/milestoneRepository.js')
const changeRepo = await import('../../repositories/memoryChangeRepository.js')
const { DomainValidationError, NotFoundError } = await import('../../services/errors.js')

const NOW = new Date('2026-12-06T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000

let t: TestDb
let user: User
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
    clock = NOW
    setClockForTests(() => clock)
})

afterEach(() => {
    resetClock()
})

async function newGoal() {
    return goalService.createGoal(
        user.id,
        {
            type: 'learning',
            title: 'JLPT N3',
            successCriteria: 'Pass',
            dueDate: '2027-07-05',
            milestones: [{ title: 'Grammar', dueDate: '2027-03-01' }],
        },
        { db: t.db },
    )
}

async function firstMilestone(goalId: string) {
    const [m] = await milestoneRepo.listByGoal(goalId, t.db)
    return m!
}

const source = (runId: string) => ({ source: { sessionId: 's1', runId }, db: t.db })

describe('propose', () => {
    it('records the change with its old value and leaves the goal untouched', async () => {
        const goal = await newGoal()
        const proposal = await service.propose(
            user.id,
            goal.id,
            [{ op: 'update_goal', fields: { dueDate: '2027-12-01' } }],
            source('r1'),
        )

        expect(proposal).toMatchObject({
            status: 'pending',
            sessionId: 's1',
            runId: 'r1',
            operations: [{ op: 'update_goal', fields: { dueDate: '2027-12-01' }, before: { dueDate: '2027-07-05' } }],
        })
        expect(proposal!.expiresAt.getTime()).toBe(NOW.getTime() + 7 * DAY)

        const after = await goalRepo.findById(user.id, goal.id, t.db)
        expect(after).toMatchObject({ dueDate: '2027-07-05', version: 1 })
    })

    it('returns null when nothing would change', async () => {
        const goal = await newGoal()
        const proposal = await service.propose(
            user.id,
            goal.id,
            [{ op: 'update_goal', fields: { dueDate: '2027-07-05', title: ' JLPT N3 ' } }],
            source('r1'),
        )
        expect(proposal).toBeNull()
    })

    it('merges proposals of one run into one and puts lifecycle changes last', async () => {
        const goal = await newGoal()
        const milestone = await firstMilestone(goal.id)
        const first = await service.propose(user.id, goal.id, [{ op: 'complete_goal' }], source('r1'))
        await service.propose(
            user.id,
            goal.id,
            [{ op: 'update_milestone', milestoneId: milestone.id, dueDate: '2027-04-01' }],
            source('r1'),
        )
        const merged = await service.propose(
            user.id,
            goal.id,
            [{ op: 'update_goal', fields: { title: 'JLPT N2' } }],
            source('r1'),
        )

        expect(merged!.id).toBe(first!.id)
        expect(merged!.operations.map((o) => o.op)).toEqual(['update_milestone', 'update_goal', 'complete_goal'])
        expect(merged!.operations[0]).toMatchObject({
            milestoneTitle: 'Grammar',
            fields: { dueDate: '2027-04-01' },
            before: { dueDate: '2027-03-01' },
        })
    })

    it('supersedes the pending proposals of earlier runs', async () => {
        const goal = await newGoal()
        const old = await service.propose(user.id, goal.id, [{ op: 'archive_goal' }], source('r1'))
        const fresh = await service.propose(user.id, goal.id, [{ op: 'complete_goal' }], source('r2'))

        expect(fresh!.id).not.toBe(old!.id)
        expect((await service.getProposal(user.id, old!.id, t.db)).status).toBe('superseded')
        expect((await service.listPending(user.id, t.db)).map((p) => p.id)).toEqual([fresh!.id])
    })

    it('rejects inactive goals, unknown milestones and other users', async () => {
        const goal = await newGoal()
        const other = await insertTestUser(t.db)

        await expect(
            service.propose(other.id, goal.id, [{ op: 'complete_goal' }], source('r1')),
        ).rejects.toBeInstanceOf(NotFoundError)
        await expect(
            service.propose(user.id, goal.id, [{ op: 'update_milestone', milestoneId: 'nope', dueDate: null }], source('r1')),
        ).rejects.toBeInstanceOf(NotFoundError)

        await goalService.completeGoal(user.id, goal.id, { db: t.db })
        await expect(
            service.propose(user.id, goal.id, [{ op: 'archive_goal' }], source('r1')),
        ).rejects.toMatchObject({ code: 'goal_not_active' })
    })
})

describe('apply', () => {
    it('applies every operation in one version with the proposal as source', async () => {
        const goal = await newGoal()
        const milestone = await firstMilestone(goal.id)
        await service.propose(user.id, goal.id, [{ op: 'update_goal', fields: { dueDate: '2027-12-01' } }], source('r1'))
        const proposal = await service.propose(
            user.id,
            goal.id,
            [{ op: 'update_milestone', milestoneId: milestone.id, dueDate: '2027-05-01' }, { op: 'complete_goal' }],
            source('r1'),
        )

        const result = await service.apply(user.id, proposal!.id, { via: 'card', db: t.db })

        expect(result).toMatchObject({ outcome: 'applied', version: 2, proposal: { status: 'applied', resolvedVia: 'card' } })
        const after = await goalRepo.findById(user.id, goal.id, t.db)
        expect(after).toMatchObject({ dueDate: '2027-12-01', lifecycle: 'completed', version: 2 })
        expect((await firstMilestone(goal.id)).dueDate).toBe('2027-05-01')

        const changes = (await changeRepo.listByGoal(goal.id, { limit: 50 }, t.db)).filter((c) => c.kind !== 'create')
        expect(changes.map((c) => c.field).sort()).toEqual(['dueDate', 'dueDate', 'lifecycle'])
        for (const c of changes) expect(c).toMatchObject({ sourceSessionId: 's1', sourceRunId: 'r1' })
    })

    it('marks the proposal stale and applies nothing when the goal changed since', async () => {
        const goal = await newGoal()
        const proposal = await service.propose(
            user.id,
            goal.id,
            [{ op: 'update_goal', fields: { dueDate: '2027-12-01', title: 'JLPT N2' } }],
            source('r1'),
        )
        await goalService.updateGoal(user.id, goal.id, { dueDate: '2027-08-01' }, { db: t.db })

        const result = await service.apply(user.id, proposal!.id, { via: 'card', db: t.db })

        expect(result).toMatchObject({ outcome: 'stale', proposal: { status: 'stale' } })
        expect(await goalRepo.findById(user.id, goal.id, t.db)).toMatchObject({
            title: 'JLPT N3',
            dueDate: '2027-08-01',
            version: 2,
        })
    })

    it('refuses confirmation from the run that proposed it', async () => {
        const goal = await newGoal()
        const proposal = await service.propose(user.id, goal.id, [{ op: 'complete_goal' }], source('r1'))
        await expect(
            service.apply(user.id, proposal!.id, { via: 'chat', runId: 'r1', db: t.db }),
        ).rejects.toMatchObject({ code: 'proposal_same_run' })

        const result = await service.apply(user.id, proposal!.id, { via: 'chat', runId: 'r2', db: t.db })
        expect(result.outcome).toBe('applied')
    })

    it('refuses expired, resolved and foreign proposals', async () => {
        const goal = await newGoal()
        const proposal = await service.propose(user.id, goal.id, [{ op: 'complete_goal' }], source('r1'))
        const other = await insertTestUser(t.db)
        await expect(service.apply(other.id, proposal!.id, { via: 'card', db: t.db })).rejects.toBeInstanceOf(NotFoundError)

        clock = new Date(NOW.getTime() + 8 * DAY)
        expect(service.effectiveStatus(proposal!)).toBe('expired')
        expect(await service.listPending(user.id, t.db)).toEqual([])
        await expect(service.apply(user.id, proposal!.id, { via: 'card', db: t.db })).rejects.toMatchObject({
            code: 'proposal_expired',
        })

        clock = NOW
        await service.reject(user.id, proposal!.id, { via: 'card', db: t.db })
        const error = await service.apply(user.id, proposal!.id, { via: 'card', db: t.db }).catch((e) => e)
        expect(error).toBeInstanceOf(DomainValidationError)
        expect(error).toMatchObject({ code: 'proposal_not_pending' })
    })
})

describe('reject', () => {
    it('marks the proposal rejected and leaves the goal untouched', async () => {
        const goal = await newGoal()
        const proposal = await service.propose(user.id, goal.id, [{ op: 'archive_goal' }], source('r1'))

        const rejected = await service.reject(user.id, proposal!.id, { via: 'chat', db: t.db })

        expect(rejected).toMatchObject({ status: 'rejected', resolvedVia: 'chat', resolvedAt: NOW })
        expect(await goalRepo.findById(user.id, goal.id, t.db)).toMatchObject({ lifecycle: 'active', version: 1 })
    })
})
