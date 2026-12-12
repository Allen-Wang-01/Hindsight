import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMBEDDING_DIMENSIONS, evidenceEmbeddings, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { consolidateGoal, SUMMARY_BATCH } = await import('../../services/consolidationService.js')
const { summarizeSession, transcriptOf } = await import('../../services/sessionSummaryService.js')
const { RECENT_PROGRESS_LIMIT, getDossier } = await import('../../services/dossierService.js')
const { renderDossier } = await import('../../agent/dossierRender.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const goalRepo = await import('../../repositories/goalRepository.js')
const upkeep = await import('../../services/memoryUpkeep.js')
const { SILENT_LOGGER } = await import('../../agent/loop.js')
const messageRepo = await import('../../repositories/messageRepository.js')
const userRepo = await import('../../repositories/userRepository.js')

const START = new Date('2026-11-01T10:00:00Z')
const HOUR = 60 * 60 * 1000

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
    clock = START
    lesson = 0
    setClockForTests(() => clock)
})

afterEach(() => {
    resetClock()
})

function fakeText(output: string) {
    const create = vi.fn<(body: { input: string }) => Promise<{ output_text: string; usage: null }>>(async () => ({
        output_text: output,
        usage: null,
    }))
    return { client: { responses: { create } }, create }
}

function fakeEmbed() {
    return vi.fn(async (texts: string[]) => texts.map(() => new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1)))
}

let lesson = 0

/** Records n progress events an hour apart, numbered on from the last call. */
async function recordMany(goalId: string, n: number) {
    for (let i = 0; i < n; i++) {
        clock = new Date(clock.getTime() + HOUR)
        lesson += 1
        await tracking.recordProgress(user.id, goalId, { summary: `Studied lesson ${lesson}` }, { db: t.db })
    }
}

async function evidenceRows() {
    return t.db.select().from(evidenceEmbeddings)
}

describe('consolidateGoal', () => {
    it('embeds each progress entry once and again only when its text changes', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        await recordMany(goal.id, 2)
        const embed = fakeEmbed()
        const { client } = fakeText('unused')

        expect(await consolidateGoal(user.id, goal.id, { db: t.db, embed, client, trace: false })).toEqual({
            embedded: 2,
            summarized: 0,
        })
        expect((await evidenceRows()).map((r) => r.content).sort()).toEqual([
            'JLPT N3 · 2026-11-01: Studied lesson 1',
            'JLPT N3 · 2026-11-01: Studied lesson 2',
        ])
        expect((await consolidateGoal(user.id, goal.id, { db: t.db, embed, client, trace: false })).embedded).toBe(0)

        const [event] = (await getDossier(user.id, goal.id, t.db)).recentProgress
        await tracking.correctProgress(user.id, goal.id, event!.id, { summary: 'Studied lesson 2 twice' }, { db: t.db })
        expect((await consolidateGoal(user.id, goal.id, { db: t.db, embed, client, trace: false })).embedded).toBe(1)
        expect(embed).toHaveBeenLastCalledWith(['JLPT N3 · 2026-11-01: Studied lesson 2 twice'], expect.anything())
    })

    it('folds older entries into the summary once enough pile up, keeping the recent ones listed', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const { client, create } = fakeText('Studied lessons 1 to 5 steadily, one a day.')
        const deps = { db: t.db, embed: fakeEmbed(), client, trace: false }

        await recordMany(goal.id, RECENT_PROGRESS_LIMIT + SUMMARY_BATCH - 1)
        expect((await consolidateGoal(user.id, goal.id, deps)).summarized).toBe(0)
        expect(create).not.toHaveBeenCalled()

        await recordMany(goal.id, 1)
        const before = await getDossier(user.id, goal.id, t.db)
        expect((await consolidateGoal(user.id, goal.id, deps)).summarized).toBe(SUMMARY_BATCH)

        const input = create.mock.calls[0]![0].input
        expect(input).toContain('- 2026-11-01 [progress] Studied lesson 1')
        expect(input).toContain(`Studied lesson ${SUMMARY_BATCH}`)
        expect(input).not.toContain(`Studied lesson ${SUMMARY_BATCH + 1}`)

        const after = await getDossier(user.id, goal.id, t.db)
        expect(after.version).toBe(before.version + 1)
        expect(after.goal.progressSummary).toBe('Studied lessons 1 to 5 steadily, one a day.')
        expect(after.recentProgress).toHaveLength(RECENT_PROGRESS_LIMIT)
        expect(after.lastProgressAt).toEqual(before.lastProgressAt)

        const text = renderDossier(after)
        expect(text).toContain('  Earlier (summary): Studied lessons 1 to 5 steadily, one a day.')
        expect(text).not.toContain('Studied lesson 1\n')
        expect(text).toContain(`Studied lesson ${SUMMARY_BATCH + 1}`)
    })

    it('still lists a backdated entry recorded after a summary', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const deps = { db: t.db, embed: fakeEmbed(), client: fakeText('Summary.').client, trace: false }
        await recordMany(goal.id, RECENT_PROGRESS_LIMIT + SUMMARY_BATCH)
        await consolidateGoal(user.id, goal.id, deps)

        await tracking.recordProgress(
            user.id,
            goal.id,
            { summary: 'Forgot to log: mock test', occurredAt: new Date(START.getTime() + HOUR / 2) },
            { db: t.db },
        )
        const dossier = await getDossier(user.id, goal.id, t.db)
        expect(dossier.recentProgress).toHaveLength(RECENT_PROGRESS_LIMIT)
        const all = await tracking.getActivity(user.id, goal.id, { limit: 100 }, t.db)
        expect(all.items.some((i) => i.type === 'progress' && i.event.summary === 'Forgot to log: mock test')).toBe(true)
        // Unsummarized: one more pass folds it in rather than losing it.
        const { create } = fakeText('Summary 2.')
        await recordMany(goal.id, SUMMARY_BATCH)
        await consolidateGoal(user.id, goal.id, { ...deps, client: { responses: { create } } })
        expect(create.mock.calls[0]![0].input).toContain('Forgot to log: mock test')
    })

    it('does not fold entries that another pass folded while the summary was being written', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        await recordMany(goal.id, RECENT_PROGRESS_LIMIT + SUMMARY_BATCH)
        const embed = fakeEmbed()
        const inner = fakeText('Inner summary.')
        const create = vi.fn(async () => {
            await consolidateGoal(user.id, goal.id, { db: t.db, embed, client: inner.client, trace: false })
            return { output_text: 'Outer summary.', usage: null }
        })

        const outer = await consolidateGoal(user.id, goal.id, { db: t.db, embed, client: { responses: { create } }, trace: false })
        expect(outer.summarized).toBe(0)
        expect((await goals.getGoal(user.id, goal.id, t.db)).progressSummary).toBe('Inner summary.')
    })

    it('records the pass, and a later change makes the goal due again', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const due = async () => (await goalRepo.listNeedingConsolidation(10, t.db)).map((g) => g.id)
        expect(await due()).toEqual([goal.id])

        const before = (await goals.getGoal(user.id, goal.id, t.db)).updatedAt
        await consolidateGoal(user.id, goal.id, { db: t.db, embed: fakeEmbed(), trace: false })
        expect((await goals.getGoal(user.id, goal.id, t.db)).updatedAt).toEqual(before)
        expect(await due()).toEqual([])

        await recordMany(goal.id, 1)
        expect(await due()).toEqual([goal.id])
    })

    it('skips a goal that does not exist', async () => {
        expect(await consolidateGoal(user.id, 'missing', { db: t.db, embed: fakeEmbed(), trace: false })).toEqual({
            embedded: 0,
            summarized: 0,
        })
    })
})

describe('dossier size caps', () => {
    it('lists at most the capped number of todos and completed milestones', async () => {
        const goal = await goals.createGoal(
            user.id,
            {
                type: 'project',
                title: 'Ship v1',
                milestones: Array.from({ length: 8 }, (_, i) => ({ title: `M${i + 1}` })),
                todos: Array.from({ length: 30 }, (_, i) => ({ title: `T${i + 1}` })),
            },
            { db: t.db },
        )
        const dossier = await getDossier(user.id, goal.id, t.db)
        for (const m of dossier.milestones.slice(0, 7)) {
            await goals.completeMilestone(user.id, goal.id, m.id, { db: t.db })
        }
        const text = renderDossier(await getDossier(user.id, goal.id, t.db))
        expect(text).toContain('(2 earlier completed milestones not listed)')
        expect(text).not.toContain('"M1"')
        expect(text).toContain('"M3"')
        expect(text).toContain('"T25"')
        expect(text).not.toContain('"T26"')
        expect(text).toContain('  ...and 5 more')
    })
})

describe('summarizeSession', () => {
    async function conversation() {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        await messageRepo.insertUserMessage(
            { sessionId: session.id, content: 'Move the exam to December, I am moving house in July', runId: 'r1', occurredAt: clock },
            t.db,
        )
        await messageRepo.insertAssistantMessage(
            { sessionId: session.id, content: 'Confirm on the card.', runId: 'r1', turns: [], stopReason: 'model_done', occurredAt: clock },
            [
                {
                    turn: 1,
                    seq: 0,
                    name: 'update_goal',
                    arguments: { goal_id: goal.id, due_date: '2027-12-01' },
                    result: { goal_id: goal.id, pending_confirmation: { changes: ['due date: none → 2027-12-01'] } },
                    ok: true,
                    errorCode: null,
                    goalId: goal.id,
                    durationMs: 5,
                    occurredAt: clock,
                },
            ],
            t.db,
        )
        await sessionRepo.touch(session.id, clock, t.db)
        return { goal, session }
    }

    it('writes the summary and files its embedding under the one goal discussed', async () => {
        const { goal, session } = await conversation()
        const { client, create } = fakeText('Moved JLPT N3 to December because of a house move in July.')

        expect(await summarizeSession(user.id, session.id, { db: t.db, client, embed: fakeEmbed(), trace: false })).toMatchObject({
            status: 'summarized',
        })
        expect(create.mock.calls[0]![0].input).toContain('(action noted: Proposed a goal change)')
        expect((await sessionRepo.findById(user.id, session.id, t.db))?.summary).toBe(
            'Moved JLPT N3 to December because of a house move in July.',
        )
        expect(await evidenceRows()).toEqual([
            expect.objectContaining({ kind: 'session_summary', sourceId: session.id, sessionId: session.id, goalId: goal.id }),
        ])

        // Nothing new since: no second call.
        expect(await summarizeSession(user.id, session.id, { db: t.db, client, embed: fakeEmbed(), trace: false })).toMatchObject({
            status: 'skipped',
        })
        expect(create).toHaveBeenCalledTimes(1)
    })

    it('stores an empty summary and drops the embedding when nothing is worth keeping', async () => {
        const { session } = await conversation()
        await summarizeSession(user.id, session.id, { db: t.db, client: fakeText('Old.').client, embed: fakeEmbed(), trace: false })

        clock = new Date(clock.getTime() + HOUR)
        await sessionRepo.touch(session.id, clock, t.db)
        expect(
            await summarizeSession(user.id, session.id, { db: t.db, client: fakeText('NONE').client, embed: fakeEmbed(), trace: false }),
        ).toMatchObject({ status: 'empty' })
        expect((await sessionRepo.findById(user.id, session.id, t.db))?.summary).toBe('')
        expect(await evidenceRows()).toEqual([])
    })

    it('renders messages and actions as a transcript', async () => {
        const { session } = await conversation()
        const text = transcriptOf(await messageRepo.listBySession(session.id, t.db))
        expect(text.split('\n')).toEqual([
            '[2026-11-01 10:00] User: Move the exam to December, I am moving house in July',
            '  (action noted: Proposed a goal change)',
            'Assistant: Confirm on the card.',
        ])
    })
})

describe('listNeedingSummary', () => {
    it('lists idle sessions with messages newer than their summary, and not running ones', async () => {
        const make = async (lastMessageAt: Date) => {
            const session = await sessionRepo.insert({ userId: user.id }, t.db)
            await sessionRepo.touch(session.id, lastMessageAt, t.db)
            return session.id
        }
        const idle = await make(START)
        await make(new Date(START.getTime() + 20 * 60_000))
        const summarized = await make(START)
        await sessionRepo.markSummarized(summarized, new Date(START.getTime() + 60_000), t.db)
        const running = await make(START)
        await sessionRepo.tryAcquireRun(running, 'run-1', t.db)
        await sessionRepo.insert({ userId: user.id }, t.db)

        const idleBefore = new Date(START.getTime() + 31 * 60_000 - upkeep.SESSION_IDLE_MS)
        expect((await sessionRepo.listNeedingSummary(idleBefore, 10, t.db)).map((s) => s.id)).toEqual([idle])
    })
})

describe('memory upkeep scheduler', () => {
    let ms: number

    function scheduler(
        opts: {
            consolidate?: (userId: string, goalId: string) => Promise<unknown>
            reflect?: (userId: string) => Promise<unknown>
        } = {},
    ) {
        const consolidate = vi.fn(opts.consolidate ?? (async () => {}))
        const summarize = vi.fn(async () => {})
        const reflect = vi.fn(opts.reflect ?? (async () => {}))
        const u = upkeep.createMemoryUpkeep({
            db: t.db,
            consolidate,
            summarize,
            reflect,
            nowMs: () => ms,
            logger: SILENT_LOGGER,
        })
        return { u, consolidate, summarize, reflect }
    }

    async function makeGoals(n: number) {
        const out = []
        for (let i = 0; i < n; i++) {
            out.push(await goals.createGoal(user.id, { type: 'project', title: `G${i}` }, { db: t.db }))
        }
        return out
    }

    beforeEach(async () => {
        ms = 1_000_000
        // Reflected just now (real time), so only the reflection test below makes the user due.
        await userRepo.markReflected(user.id, new Date(), t.db)
    })

    it('reflects for a user active since the last reflection, once a day, and not right after a message', async () => {
        await makeGoals(1)
        ms = Date.now() + 25 * 60 * 60_000
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        await messageRepo.insertUserMessage({ sessionId: session.id, content: 'hi', runId: 'r1', occurredAt: clock }, t.db)
        const { u, reflect } = scheduler({
            reflect: async (userId) => userRepo.markReflected(userId, new Date(ms), t.db),
        })

        // The message was just sent (real time): wait until the conversation is quiet.
        ms = Date.now() + 10 * 60_000
        await u.sweep()
        expect(reflect).not.toHaveBeenCalled()

        ms = Date.now() + 25 * 60 * 60_000
        await u.sweep()
        expect(reflect).toHaveBeenCalledWith(user.id)

        // Reflected: not again within the day, nor without new activity.
        ms += 2 * 60 * 60_000
        await u.sweep()
        ms += 48 * 60 * 60_000
        await u.sweep()
        expect(reflect).toHaveBeenCalledTimes(1)
    })

    it('runs due goals and idle conversations', async () => {
        const [goal] = await makeGoals(1)
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        await sessionRepo.touch(session.id, START, t.db)
        clock = new Date(START.getTime() + 31 * 60_000)
        const { u, consolidate, summarize } = scheduler()

        expect(await u.sweep()).toMatchObject({ done: 2, failed: 0 })
        expect(consolidate).toHaveBeenCalledWith(user.id, goal!.id)
        expect(summarize).toHaveBeenCalledWith(user.id, session.id)
    })

    it('backs off a failing item, retries it later, and gives up after the last attempt', async () => {
        await makeGoals(1)
        const { u, consolidate } = scheduler({
            consolidate: async () => {
                throw new Error('model down')
            },
        })

        expect(await u.sweep()).toMatchObject({ failed: 1 })
        expect(await u.sweep()).toMatchObject({ failed: 0, skipped: 1 })
        expect(consolidate).toHaveBeenCalledTimes(1)

        for (let attempt = 2; attempt <= upkeep.MAX_ATTEMPTS; attempt++) {
            ms += upkeep.RETRY_BASE_MS * 2 ** (attempt - 2)
            await u.sweep()
        }
        expect(consolidate).toHaveBeenCalledTimes(upkeep.MAX_ATTEMPTS)
        // Given up: marked as handled, so it is not picked again until it changes.
        expect(await goalRepo.listNeedingConsolidation(10, t.db)).toEqual([])
        ms += upkeep.RETRY_BASE_MS * 100
        await u.sweep()
        expect(consolidate).toHaveBeenCalledTimes(upkeep.MAX_ATTEMPTS)
    })

    it('stops a sweep after several failures in a row', async () => {
        await makeGoals(upkeep.MAX_CONSECUTIVE_FAILURES + 2)
        const { u, consolidate } = scheduler({
            consolidate: async () => {
                throw new Error('model down')
            },
        })
        expect(await u.sweep()).toMatchObject({ failed: upkeep.MAX_CONSECUTIVE_FAILURES, halted: true })
        expect(consolidate).toHaveBeenCalledTimes(upkeep.MAX_CONSECUTIVE_FAILURES)
    })

    it('runs at most a batch per sweep', async () => {
        await makeGoals(upkeep.SWEEP_BATCH + 3)
        const { u, consolidate } = scheduler({
            consolidate: async (userId, goalId) => goalRepo.markConsolidated(goalId, new Date(), t.db),
        })
        expect(await u.sweep()).toMatchObject({ done: upkeep.SWEEP_BATCH })
        expect(await u.sweep()).toMatchObject({ done: 3 })
        expect(consolidate).toHaveBeenCalledTimes(upkeep.SWEEP_BATCH + 3)
    })

    it('consolidates a changed goal once its writes settle', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
            const { u, consolidate } = scheduler()
            u.goalsChanged(user.id, ['g1', 'g1'])
            await vi.advanceTimersByTimeAsync(upkeep.GOAL_SETTLE_MS - 1000)
            u.goalsChanged(user.id, ['g1'])
            await vi.advanceTimersByTimeAsync(upkeep.GOAL_SETTLE_MS - 1000)
            expect(consolidate).not.toHaveBeenCalled()
            await vi.advanceTimersByTimeAsync(1000)
            expect(consolidate).toHaveBeenCalledTimes(1)
            expect(consolidate).toHaveBeenCalledWith(user.id, 'g1')

            u.goalsChanged(user.id, ['g2'])
            await u.stop()
            await vi.advanceTimersByTimeAsync(upkeep.GOAL_SETTLE_MS)
            expect(consolidate).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })
})
