import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMBEDDING_DIMENSIONS, memoryChanges, progressEvents, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { createGoalHandlers } = await import('../../agent/tools/goalHandlers.js')
const { GOAL_TOOLS } = await import('../../agent/tools/goalTools.js')
const { createSkillState } = await import('../../agent/tools/skillTools.js')
const goals = await import('../../services/goalService.js')
const dossiers = await import('../../services/dossierService.js')
const evidenceRepo = await import('../../repositories/evidenceRepository.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const userMemory = await import('../../services/userMemoryService.js')
const { describeToolCall } = await import('../../agent/toolDisplay.js')

const NOW = new Date('2026-11-27T10:00:00Z')

let t: TestDb
let user: User
let handlers: ReturnType<typeof createGoalHandlers>

beforeAll(async () => {
    t = await createTestDb()
    handlers = createGoalHandlers(t.db)
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
    let ticks = 0
    setClockForTests(() => new Date(NOW.getTime() + ticks++ * 1000))
})

afterEach(() => {
    resetClock()
})

function ctx(overrides: { userId?: string | undefined; sessionId?: string; runId?: string } = {}) {
    return {
        signal: new AbortController().signal,
        runId: 'run-1',
        sessionId: 'session-1',
        userId: user.id,
        ...overrides,
    }
}

async function call(name: string, args: Record<string, unknown>, context = ctx()) {
    const handler = handlers[name]
    if (!handler) throw new Error(`no handler ${name}`)
    return handler(args, context)
}

// Results are plain JSON objects; this reads them without casting at every call site.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose on purpose: tests reach into many result shapes
type Json = Record<string, any>
function res(outcome: { result: unknown }): Json {
    return outcome.result as Json
}

async function newGoal(title = 'JLPT N3') {
    return goals.createGoal(user.id, { type: 'learning', title }, { db: t.db })
}

describe('goal tool registry', () => {
    it('defines exactly the tools that have handlers', () => {
        const defined = GOAL_TOOLS.map((tool) => (tool as { name: string }).name).sort()
        expect(defined).toEqual(Object.keys(handlers).sort())
        expect(defined).toHaveLength(24)
    })
})

describe('shared handler behaviour', () => {
    it('returns internal when the context has no user', async () => {
        const goal = await newGoal()
        const out = await call('get_goal_dossier', { goal_id: goal.id }, ctx({ userId: undefined }))
        expect(res(out).error).toMatchObject({ code: 'internal' })
    })

    it('rejects arguments that fail the schema with invalid_argument', async () => {
        const out = await call('add_milestone', { goal_id: 'g1' })
        expect(res(out).error.code).toBe('invalid_argument')
        expect(res(out).error.message).toMatch(/title/)
    })

    it("treats another user's goal as not_found", async () => {
        const other = await insertTestUser(t.db)
        const theirs = await goals.createGoal(other.id, { type: 'learning', title: 'Theirs' }, { db: t.db })
        for (const [name, args] of [
            ['get_goal_dossier', { goal_id: theirs.id }],
            ['record_progress', { goal_id: theirs.id, summary: 'x' }],
            ['set_goal_lifecycle', { goal_id: theirs.id, action: 'complete' }],
        ] as const) {
            const out = await call(name, args)
            expect(res(out).error.code).toBe('not_found')
        }
    })

    it('passes domain errors through as invalid_argument with a reason', async () => {
        const goal = await newGoal()
        await goals.completeGoal(user.id, goal.id, { db: t.db })

        const out = await call('add_todo', { goal_id: goal.id, title: 'More' })
        expect(res(out).error).toMatchObject({ code: 'invalid_argument', reason: 'goal_not_active' })

        const badDate = await call('update_goal', { goal_id: goal.id, due_date: '2027-02-30' })
        expect(res(badDate).error).toMatchObject({ code: 'invalid_argument', reason: 'invalid_date' })
    })
})

describe('get_goal_dossier and create_goal', () => {
    it('reads a dossier and reports it to the system with version and text', async () => {
        const goal = await newGoal()
        const out = await call('get_goal_dossier', { goal_id: goal.id })
        expect(res(out)).toMatchObject({ goal_id: goal.id, version: 1 })
        expect(res(out).dossier).toContain(`Goal ${goal.id} (version 1)`)
        expect(out.goal).toEqual({ goalId: goal.id, version: 1, rendered: res(out).dossier })
    })

    it('creates a goal with its initial plan and records the source on every change', async () => {
        const out = await call('create_goal', {
            type: 'learning',
            title: 'JLPT N3',
            due_date: '2027-07-05',
            motivation: 'Work in Japan',
            milestones: [{ title: 'Grammar book' }],
            todos: [{ title: 'Chapter 1', milestone_index: 0 }],
        })
        const goalId = res(out).goal_id as string
        expect(res(out).dossier).toContain('"Grammar book"')
        expect(res(out).dossier).toContain('"Chapter 1"')
        expect(res(out).dossier).toContain('Motivation: Work in Japan')
        expect(out.goal).toMatchObject({ goalId, version: 1 })

        const changes = await t.db.select().from(memoryChanges)
        expect(changes).toHaveLength(3)
        expect(changes.every((c) => c.sourceSessionId === 'session-1' && c.sourceRunId === 'run-1')).toBe(true)
    })

    it('rejects a todo index with no matching milestone', async () => {
        const out = await call('create_goal', {
            type: 'learning',
            title: 'x',
            todos: [{ title: 't', milestone_index: 0 }],
        })
        expect(res(out).error).toMatchObject({ code: 'invalid_argument', reason: 'invalid_reference' })
    })
})

describe('goal edits', () => {
    it('updates only the fields passed and refuses an empty update', async () => {
        const goal = await newGoal()
        const out = await call('update_goal', { goal_id: goal.id, baseline: 'N4 passed', due_date: null })
        expect(res(out).goal).toMatchObject({ title: 'JLPT N3', baseline: 'N4 passed', due_date: null })
        expect(out.goal).toEqual({ goalId: goal.id })

        const empty = await call('update_goal', { goal_id: goal.id })
        expect(res(empty).error.code).toBe('invalid_argument')
    })

    it('proposes completing or archiving and reopens at once', async () => {
        const goal = await newGoal()
        const complete = await call('set_goal_lifecycle', { goal_id: goal.id, action: 'complete' })
        const proposalId = res(complete).pending_confirmation.proposal_id as string
        expect(res(complete).pending_confirmation.changes).toEqual(['mark the goal completed'])
        expect(complete.goal).toEqual({ goalId: goal.id, proposalId })
        expect((await goals.getGoal(user.id, goal.id, t.db)).lifecycle).toBe('active')

        const confirmed = await call(
            'resolve_proposal',
            { proposal_id: proposalId, decision: 'confirm' },
            ctx({ runId: 'run-2' }),
        )
        expect(res(confirmed)).toMatchObject({ outcome: 'applied', goal_id: goal.id })
        expect((await goals.getGoal(user.id, goal.id, t.db)).lifecycle).toBe('completed')

        const reopened = await call('set_goal_lifecycle', { goal_id: goal.id, action: 'reopen' })
        expect(res(reopened).goal.lifecycle).toBe('active')
    })

    it('applies description fields at once and proposes title and due date', async () => {
        const goal = await newGoal()
        const out = await call('update_goal', {
            goal_id: goal.id,
            baseline: 'N4 passed',
            due_date: '2027-12-01',
            title: 'JLPT N2',
        })
        expect(res(out).goal).toMatchObject({ title: 'JLPT N3', baseline: 'N4 passed', due_date: null })
        expect(res(out).pending_confirmation.changes).toEqual([
            'title: "JLPT N3" → "JLPT N2"',
            'due date: none → 2027-12-01',
        ])
        expect((await goals.getGoal(user.id, goal.id, t.db)).title).toBe('JLPT N3')

        const unchanged = await call('update_goal', { goal_id: goal.id, title: 'JLPT N3' }, ctx({ runId: 'run-2' }))
        expect(res(unchanged).note).toMatch(/Nothing changed/)
    })

    it('refuses to confirm a proposal in the run that made it', async () => {
        const goal = await newGoal()
        const out = await call('set_goal_lifecycle', { goal_id: goal.id, action: 'archive' })
        const proposalId = res(out).pending_confirmation.proposal_id as string

        const same = await call('resolve_proposal', { proposal_id: proposalId, decision: 'confirm' })
        expect(res(same).error).toMatchObject({ code: 'invalid_argument', reason: 'proposal_same_run' })

        const rejected = await call(
            'resolve_proposal',
            { proposal_id: proposalId, decision: 'reject' },
            ctx({ runId: 'run-2' }),
        )
        expect(res(rejected).outcome).toBe('rejected')
        expect((await goals.getGoal(user.id, goal.id, t.db)).lifecycle).toBe('active')
    })

    it('logs corrections as correction changes', async () => {
        const goal = await newGoal()
        await call('update_goal', { goal_id: goal.id, baseline: 'N5', correction: true })
        const rows = await t.db.select().from(memoryChanges)
        expect(rows.find((r) => r.field === 'baseline')).toMatchObject({ kind: 'correction', newValue: 'N5' })
    })
})

describe('milestones and todos', () => {
    it('adds, updates and completes a milestone', async () => {
        const goal = await newGoal()
        const added = res(await call('add_milestone', { goal_id: goal.id, title: 'Grammar', due_date: '2027-01-31' }))
        const milestoneId = added.milestone.milestone_id as string
        expect(added).toMatchObject({ goal_id: goal.id, milestone: { title: 'Grammar', status: 'pending' } })

        const updated = res(
            await call('update_milestone', {
                goal_id: goal.id,
                milestone_id: milestoneId,
                title: 'Grammar II',
                due_date: '2027-02-28',
            }),
        )
        expect(updated.milestone).toMatchObject({ title: 'Grammar II', due_date: '2027-01-31' })
        expect(updated.pending_confirmation.changes).toEqual([
            'milestone "Grammar" due date: 2027-01-31 → 2027-02-28',
        ])

        const done = res(await call('complete_milestone', { goal_id: goal.id, milestone_id: milestoneId }))
        expect(done.milestone.status).toBe('done')

        const missing = await call('complete_milestone', { goal_id: goal.id, milestone_id: 'nope' })
        expect(res(missing).error.code).toBe('not_found')
    })

    it('adds a todo under a milestone and moves it through every status', async () => {
        const goal = await newGoal()
        const milestone = res(await call('add_milestone', { goal_id: goal.id, title: 'Grammar' })).milestone
        const todo = res(
            await call('add_todo', { goal_id: goal.id, title: 'Chapter 1', milestone_id: milestone.milestone_id }),
        ).todo
        expect(todo).toMatchObject({ milestone_id: milestone.milestone_id, status: 'open' })

        const moved = res(await call('update_todo', { goal_id: goal.id, todo_id: todo.todo_id, milestone_id: null }))
        expect(moved.todo.milestone_id).toBeNull()

        for (const status of ['done', 'open', 'dropped', 'open'] as const) {
            const out = res(await call('set_todo_status', { goal_id: goal.id, todo_id: todo.todo_id, status }))
            expect(out.todo.status).toBe(status)
        }
    })
})

describe('correct_progress', () => {
    it('fixes a progress entry and logs the old value as a correction', async () => {
        const goal = await newGoal()
        const recorded = res(await call('record_progress', { goal_id: goal.id, summary: 'Studied 2 hours' }))
        const eventId = recorded.progress.event_id as string

        const out = res(
            await call('correct_progress', {
                goal_id: goal.id,
                progress_event_id: eventId,
                summary: 'Studied 3 hours',
                occurred_at: '2026-11-26',
            }),
        )
        expect(out.progress).toMatchObject({ summary: 'Studied 3 hours', occurred_at: '2026-11-26T12:00:00.000Z' })
        expect(out.before).toEqual(recorded.progress)

        const rows = (await t.db.select().from(memoryChanges)).filter((r) => r.entity === 'progress_event')
        expect(rows.map((r) => [r.kind, r.field, r.oldValue]).sort()).toEqual([
            ['correction', 'occurredAt', recorded.progress.occurred_at],
            ['correction', 'summary', 'Studied 2 hours'],
        ])

        const empty = await call('correct_progress', { goal_id: goal.id, progress_event_id: eventId })
        expect(res(empty).error.code).toBe('invalid_argument')
    })

    it('refuses completion events', async () => {
        const goal = await newGoal()
        const todo = res(await call('add_todo', { goal_id: goal.id, title: 'Kanji' }))
        await call('set_todo_status', { goal_id: goal.id, todo_id: todo.todo.todo_id, status: 'done' })
        const [event] = await t.db.select().from(progressEvents)
        const out = await call('correct_progress', { goal_id: goal.id, progress_event_id: event!.id, summary: 'x' })
        expect(res(out).error).toMatchObject({ reason: 'not_correctable' })
    })
})

describe('progress and blockers', () => {
    it('records progress with its source, and back-dates a bare date to midday UTC', async () => {
        const goal = await newGoal()
        const today = res(await call('record_progress', { goal_id: goal.id, summary: 'Studied 1 hour' }))
        expect(today.progress.summary).toBe('Studied 1 hour')

        const earlier = res(
            await call('record_progress', { goal_id: goal.id, summary: 'Mock test 62%', occurred_at: '2026-11-25' }),
        )
        expect(earlier.progress.occurred_at).toBe('2026-11-25T12:00:00.000Z')

        const rows = await t.db.select().from(progressEvents)
        expect(rows.every((r) => r.sourceSessionId === 'session-1' && r.sourceRunId === 'run-1')).toBe(true)
    })

    it("caps today's bare date at the current time and rejects the future", async () => {
        const goal = await newGoal()
        const out = res(await call('record_progress', { goal_id: goal.id, summary: 'x', occurred_at: '2026-11-27' }))
        expect(new Date(out.progress.occurred_at as string).getTime()).toBeLessThan(
            new Date('2026-11-27T12:00:00Z').getTime(),
        )

        const future = await call('record_progress', { goal_id: goal.id, summary: 'x', occurred_at: '2026-12-25' })
        expect(res(future).error).toMatchObject({ code: 'invalid_argument', reason: 'invalid_date' })

        const garbage = await call('record_progress', { goal_id: goal.id, summary: 'x', occurred_at: 'last week' })
        expect(res(garbage).error).toMatchObject({ code: 'invalid_argument', reason: 'invalid_date' })
    })

    it('reports a new blocker, counts it again by id, and resolves it', async () => {
        const goal = await newGoal()
        const created = res(await call('report_blocker', { goal_id: goal.id, title: 'No time on weekdays' })).blocker
        expect(created).toMatchObject({ status: 'open', occurrence_count: 1 })

        const again = res(await call('report_blocker', { goal_id: goal.id, blocker_id: created.blocker_id })).blocker
        expect(again.occurrence_count).toBe(2)

        const both = await call('report_blocker', { goal_id: goal.id, blocker_id: created.blocker_id, title: 'x' })
        expect(res(both).error.code).toBe('invalid_argument')
        const neither = await call('report_blocker', { goal_id: goal.id })
        expect(res(neither).error.code).toBe('invalid_argument')

        const resolved = res(await call('resolve_blocker', { goal_id: goal.id, blocker_id: created.blocker_id })).blocker
        expect(resolved.status).toBe('resolved')
    })
})

describe('rendered dossier', () => {
    it('shows status reasons with numbers, every id, blocker counts and the next step', async () => {
        const goal = await goals.createGoal(
            user.id,
            {
                type: 'learning',
                title: 'JLPT N3',
                dueDate: '2027-07-05',
                milestones: [{ title: 'Grammar', dueDate: '2026-11-20' }],
                todos: [{ title: 'Chapter 1', milestoneIndex: 0 }],
            },
            { db: t.db },
        )
        const blocker = res(await call('report_blocker', { goal_id: goal.id, title: 'Tired after work' })).blocker
        await call('report_blocker', { goal_id: goal.id, blocker_id: blocker.blocker_id })
        await call('record_progress', { goal_id: goal.id, summary: 'Studied kanji' })

        const dossier = await dossiers.getDossier(user.id, goal.id, t.db)
        const text = res(await call('get_goal_dossier', { goal_id: goal.id })).dossier as string

        expect(text).toContain(`Goal ${goal.id} (version ${dossier.version}) · learning · "JLPT N3"`)
        expect(text).toContain(`milestone ${dossier.milestones[0]!.id} "Grammar" is 7 days past due (2026-11-20)`)
        expect(text).toContain('Status: off_track')
        expect(text).toContain(`[ ] ${dossier.milestones[0]!.id} "Grammar" · due 2026-11-20`)
        expect(text).toContain(`- ${dossier.openTodos[0]!.id} "Chapter 1" · milestone ${dossier.milestones[0]!.id}`)
        expect(text).toContain(`${blocker.blocker_id} "Tired after work" · reported 2 times`)
        expect(text).toContain(`- 2026-11-27 · ${dossier.recentProgress[0]!.id} [progress] Studied kanji`)
        expect(text).toContain('Notes: none yet.')
        expect(text).toContain(`Next step: todo ${dossier.openTodos[0]!.id} "Chapter 1"`)
    })
})

describe('search_history', () => {
    /** A unit vector along axis 0 with some of axis 1: more side weight, lower similarity to the query. */
    function vec(side: number): number[] {
        const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
        v[0] = 1
        v[1] = side
        return v
    }
    const embed = vi.fn(async (texts: string[]) => texts.map(() => vec(0)))
    const search = (args: Record<string, unknown>, context = ctx()) =>
        createGoalHandlers(t.db, { embed }).search_history!(args, context)

    it('returns hits above the floor with relatedness, titles and no scores, leaving out this conversation', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const earlier = await sessionRepo.insert({ userId: user.id, title: 'Exam date' }, t.db)
        const current = await sessionRepo.insert({ userId: user.id }, t.db)
        const at = new Date('2026-11-03T09:00:00Z')
        const save = (sourceId: string, kind: 'progress_event' | 'session_summary', side: number, extra = {}) =>
            evidenceRepo.upsert(
                { userId: user.id, kind, sourceId, content: `text ${sourceId}`, embedding: vec(side), occurredAt: at, ...extra },
                t.db,
            )
        await save(earlier.id, 'session_summary', 0.5, { sessionId: earlier.id })
        await save('p1', 'progress_event', 2, { goalId: goal.id })
        await save('p2', 'progress_event', 4, { goalId: goal.id })
        await save(current.id, 'session_summary', 0, { sessionId: current.id })

        const outcome = await search({ query: 'why did I move the exam' }, ctx({ sessionId: current.id }))
        expect(embed).toHaveBeenLastCalledWith(['why did I move the exam'], {
            callSite: 'embedding_search_history',
            userId: user.id,
        })
        expect(res(outcome)).toEqual({
            query: 'why did I move the exam',
            count: 2,
            results: [
                {
                    kind: 'conversation',
                    date: '2026-11-03',
                    summary: `text ${earlier.id}`,
                    relatedness: 'strong',
                    goal_id: null,
                    goal_title: null,
                    session_id: earlier.id,
                    session_title: 'Exam date',
                },
                {
                    kind: 'progress',
                    date: '2026-11-03',
                    summary: 'text p1',
                    relatedness: 'weak',
                    goal_id: goal.id,
                    goal_title: 'JLPT N3',
                    session_id: null,
                    session_title: null,
                },
            ],
        })
        expect(outcome.hits?.map((h) => [h.record_id, h.relatedness])).toEqual([
            [earlier.id, 'strong'],
            ['p1', 'weak'],
        ])
        expect(outcome.hits?.[0]?.similarity).toBeCloseTo(1 / Math.sqrt(1.25))
        expect(outcome.goal).toBeUndefined()
    })

    it('answers an empty search with count 0 and a note', async () => {
        const outcome = await search({ query: 'anything' })
        expect(res(outcome)).toMatchObject({ count: 0, results: [] })
        expect(res(outcome).note).toMatch(/no record/)
    })

    it('rejects an empty query and an unknown goal', async () => {
        expect(res(await search({ query: '  ' })).error.code).toBe('invalid_argument')
        expect(res(await search({ query: 'x', goal_id: 'missing' })).error.code).toBe('not_found')
    })
})

describe('user memory tools', () => {
    it('remembers with the conversation as source', async () => {
        const out = await call('remember', { kind: 'preference', content: 'Studies best in the morning' })
        expect(res(out).memory).toMatchObject({ kind: 'preference', content: 'Studies best in the morning', valid_until: null })
        expect(out.userMemory?.memoryId).toBe(res(out).memory.memory_id)
        const [m] = await userMemory.listActive(user.id, t.db)
        expect(m).toMatchObject({ source: 'chat', sourceSessionId: 'session-1', sourceRunId: 'run-1' })
    })

    it('maps limits and validation to invalid_argument with a reason', async () => {
        const long = await call('remember', { kind: 'fact', content: 'x'.repeat(301) })
        expect(res(long).error).toMatchObject({ code: 'invalid_argument', reason: 'content_too_long' })
        const badKind = await call('remember', { kind: 'mood', content: 'ok' })
        expect(res(badKind).error).toMatchObject({ code: 'invalid_argument', reason: 'invalid_type' })
        const missing = await call('remember', { kind: 'fact' })
        expect(res(missing).error).toMatchObject({ code: 'invalid_argument' })
        for (let i = 0; i < userMemory.MAX_VALID_MEMORIES; i++) {
            await userMemory.remember(user.id, { kind: 'fact', content: `fact ${i}` }, { db: t.db })
        }
        const full = await call('remember', { kind: 'fact', content: 'one more' })
        expect(res(full).error).toMatchObject({ code: 'invalid_argument', reason: 'memory_full' })
    })

    it('updates with the previous value, and reports a no-op', async () => {
        const { memory_id } = res(await call('remember', { kind: 'preference', content: 'Mornings' })).memory
        const out = await call('update_memory', { memory_id, content: 'Evenings' })
        expect(res(out)).toMatchObject({
            memory: { memory_id, content: 'Evenings' },
            before: { kind: 'preference', content: 'Mornings', valid_until: null },
        })
        const same = await call('update_memory', { memory_id, content: 'Evenings' })
        expect(res(same)).toEqual({ memory_id, note: expect.any(String) })
        expect(same.userMemory).toBeUndefined()
        const empty = await call('update_memory', { memory_id })
        expect(res(empty).error).toMatchObject({ code: 'invalid_argument' })
    })

    it('forgets by archiving; unknown and foreign ids are not_found', async () => {
        const { memory_id } = res(await call('remember', { kind: 'fact', content: 'Has a cat' })).memory
        const out = await call('forget', { memory_id })
        expect(res(out).forgotten).toMatchObject({ memory_id, content: 'Has a cat' })
        expect(await userMemory.listActive(user.id, t.db)).toHaveLength(0)
        const again = await call('forget', { memory_id })
        expect(res(again).error).toMatchObject({ reason: 'memory_not_active' })

        const unknown = await call('update_memory', { memory_id: 'nope', content: 'x' })
        expect(res(unknown).error).toMatchObject({ code: 'not_found' })
        const other = await insertTestUser(t.db)
        const foreign = await call('forget', { memory_id }, ctx({ userId: other.id }))
        expect(res(foreign).error).toMatchObject({ code: 'not_found' })
    })
})

describe('skill tools', () => {
    let skillHandlers: ReturnType<typeof createGoalHandlers>

    beforeEach(() => {
        skillHandlers = createGoalHandlers(t.db, { skills: createSkillState() })
    })

    function callSkill(name: string, args: Record<string, unknown>) {
        return skillHandlers[name]!(args, ctx())
    }

    it('returns a skill once, then says it is already loaded', async () => {
        const first = await callSkill('load_skill', { name: 'learning' })
        expect(res(first)).toMatchObject({ skill: 'learning', content: expect.stringContaining('LEARNING GOALS') })

        const again = await callSkill('load_skill', { name: 'learning' })
        expect(res(again)).toEqual({ skill: 'learning', note: expect.any(String) })
    })

    it('rejects core and unknown names', async () => {
        expect(res(await callSkill('load_skill', { name: 'core' })).error).toMatchObject({ reason: 'unknown_skill' })
        expect(res(await callSkill('load_skill', { name: 'cooking' })).error).toMatchObject({ reason: 'unknown_skill' })
    })

    it('reminds to load the skill on a dossier read until it is loaded', async () => {
        const goal = await newGoal()
        const before = res(await callSkill('get_goal_dossier', { goal_id: goal.id }))
        expect(before.skill_not_loaded).toMatch(/^learning: call load_skill/)

        await callSkill('load_skill', { name: 'learning' })
        const after = res(await callSkill('get_goal_dossier', { goal_id: goal.id }))
        expect(after).not.toHaveProperty('skill_not_loaded')
    })
})

describe('continuing progress', () => {
    async function startEntry() {
        const goal = await newGoal()
        const first = res(await call('record_progress', { goal_id: goal.id, summary: 'Practiced て-form: 1 round, 4/5' }))
        return { goal, eventId: first.progress.event_id as string }
    }

    it('rewrites the same entry, keeps its time, bumps the version and logs no change', async () => {
        const { goal, eventId } = await startEntry()
        const [before] = await t.db.select().from(progressEvents)
        const changesBefore = (await t.db.select().from(memoryChanges)).length
        const versionBefore = (await goals.getGoal(user.id, goal.id, t.db)).version

        const args = { goal_id: goal.id, summary: 'Practiced て-form: 3 rounds, 11/15', continue_progress_id: eventId }
        const out = await call('record_progress', args)
        expect(res(out).progress).toMatchObject({ event_id: eventId, summary: 'Practiced て-form: 3 rounds, 11/15' })

        const rows = await t.db.select().from(progressEvents)
        expect(rows).toHaveLength(1)
        expect(rows[0]!.occurredAt).toEqual(before!.occurredAt)
        expect(await t.db.select().from(memoryChanges)).toHaveLength(changesBefore)
        expect((await goals.getGoal(user.id, goal.id, t.db)).version).toBe(versionBefore + 1)
        expect(describeToolCall({ name: 'record_progress', arguments: args, result: out.result, ok: true, errorCode: null }).label).toBe(
            'Updated progress',
        )
    })

    it('refuses entries from another conversation, folded into the summary, or of another kind', async () => {
        const { goal, eventId } = await startEntry()
        const continueIn = (sessionId: string, id: string) =>
            call('record_progress', { goal_id: goal.id, summary: 'More', continue_progress_id: id }, ctx({ sessionId }))

        expect(res(await continueIn('session-2', eventId)).error).toMatchObject({ reason: 'progress_not_continuable' })

        await t.db.update(progressEvents).set({ summarizedAt: NOW })
        expect(res(await continueIn('session-1', eventId)).error).toMatchObject({ reason: 'progress_not_continuable' })

        const todo = await goals.addTodo(user.id, goal.id, { title: 'Chapter 1' }, { db: t.db, source: { sessionId: 'session-1' } })
        await call('set_todo_status', { goal_id: goal.id, todo_id: todo.id, status: 'done' })
        const [done] = await t.db.select().from(progressEvents).where(eq(progressEvents.kind, 'todo_done'))
        expect(res(await continueIn('session-1', done!.id)).error).toMatchObject({ reason: 'progress_not_continuable' })
    })

    it('rejects a time together with continue_progress_id', async () => {
        const { goal, eventId } = await startEntry()
        const out = await call('record_progress', {
            goal_id: goal.id,
            summary: 'More',
            continue_progress_id: eventId,
            occurred_at: '2026-11-26',
        })
        expect(res(out).error).toMatchObject({ code: 'invalid_argument', message: expect.stringContaining('correct_progress') })
    })
})
