import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionGoals, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const goals = await import('../../services/goalService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const sessionGoalRepo = await import('../../repositories/sessionGoalRepository.js')
const messageRepo = await import('../../repositories/messageRepository.js')
const { createGoalHandlers } = await import('../../agent/tools/goalHandlers.js')
const { describeToolCall } = await import('../../agent/toolDisplay.js')

const NOW = new Date('2026-12-10T10:00:00Z')
const at = (iso: string) => new Date(iso)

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

async function newGoal(title = 'JLPT N3') {
    return goals.createGoal(user.id, { type: 'learning', title }, { db: t.db })
}

async function newSession(values: { title?: string; lastMessageAt?: Date } = {}) {
    return sessionRepo.insert({ userId: user.id, ...values }, t.db)
}

async function links() {
    return t.db.select().from(sessionGoals)
}

/** Saves an assistant message whose tool calls touched these goals. */
async function saveCalls(sessionId: string, calls: { goalId: string | null; occurredAt: Date }[]) {
    await messageRepo.insertAssistantMessage(
        { sessionId, content: 'ok', runId: 'r1', occurredAt: NOW },
        calls.map((c, seq) => ({
            turn: 1,
            seq,
            name: 'get_goal_dossier',
            arguments: {},
            result: {},
            ok: true,
            errorCode: null,
            goalId: c.goalId,
            goalVersion: null,
            proposalId: null,
            durationMs: 1,
            occurredAt: c.occurredAt,
        })),
        t.db,
    )
}

describe('session goal links', () => {
    it('links goals touched by saved tool calls, keeping the first source and moving the last time forward', async () => {
        const goal = await newGoal()
        const session = await newSession()
        await sessionGoalRepo.link(session.id, [{ goalId: goal.id, source: 'preload', at: at('2026-12-01T09:00:00Z') }], t.db)
        await saveCalls(session.id, [
            { goalId: goal.id, occurredAt: at('2026-12-02T09:00:00Z') },
            { goalId: goal.id, occurredAt: at('2026-12-03T09:00:00Z') },
            { goalId: null, occurredAt: at('2026-12-03T09:00:00Z') },
        ])

        expect(await links()).toEqual([
            {
                sessionId: session.id,
                goalId: goal.id,
                source: 'preload',
                firstLinkedAt: at('2026-12-01T09:00:00Z'),
                lastLinkedAt: at('2026-12-03T09:00:00Z'),
            },
        ])
    })

    it('skips goals that do not exist instead of failing the save', async () => {
        const session = await newSession()
        await saveCalls(session.id, [{ goalId: 'missing', occurredAt: NOW }])
        expect(await links()).toEqual([])
        expect(await messageRepo.listBySession(session.id, t.db)).toHaveLength(1)
    })

    it('backfills links from existing tool calls with the migration statement', async () => {
        const goal = await newGoal()
        const other = await newGoal('Ship v1')
        const session = await newSession()
        await saveCalls(session.id, [
            { goalId: goal.id, occurredAt: at('2026-12-02T09:00:00Z') },
            { goalId: goal.id, occurredAt: at('2026-12-04T09:00:00Z') },
            { goalId: other.id, occurredAt: at('2026-12-03T09:00:00Z') },
        ])
        await t.db.delete(sessionGoals)

        const migration = readFileSync(new URL('../../db/migrations/0012_glamorous_quentin_quire.sql', import.meta.url), 'utf8')
        const backfill = migration.slice(migration.indexOf('INSERT INTO "session_goals"'))
        await t.db.execute(sql.raw(backfill))

        const rows = (await links()).sort((a, b) => a.firstLinkedAt.getTime() - b.firstLinkedAt.getTime())
        expect(rows.map((r) => [r.goalId, r.source, r.firstLinkedAt, r.lastLinkedAt])).toEqual([
            [goal.id, 'tool', at('2026-12-02T09:00:00Z'), at('2026-12-04T09:00:00Z')],
            [other.id, 'tool', at('2026-12-03T09:00:00Z'), at('2026-12-03T09:00:00Z')],
        ])
    })
})

describe('list_goal_conversations', () => {
    const handlers = () => createGoalHandlers(t.db)
    const call = (args: Record<string, unknown>, userId = user.id, sessionId = 'current') =>
        handlers().list_goal_conversations!(args, { signal: new AbortController().signal, runId: 'r1', sessionId, userId })

    it('lists linked conversations newest first with their summary state, leaving out the current one', async () => {
        const goal = await newGoal()
        const unrelated = await newGoal('Ship v1')
        const old = await newSession({ title: 'Kanji drills', lastMessageAt: at('2026-12-01T09:00:00Z') })
        const recent = await newSession({ title: 'て-form practice', lastMessageAt: at('2026-12-08T09:00:00Z') })
        const fresh = await newSession({ title: 'Grammar check', lastMessageAt: at('2026-12-09T09:00:00Z') })
        const empty = await newSession({ title: 'Small talk', lastMessageAt: at('2026-12-05T09:00:00Z') })
        const other = await newSession({ title: 'Website', lastMessageAt: at('2026-12-09T12:00:00Z') })
        for (const s of [old, recent, fresh, empty]) await sessionGoalRepo.link(s.id, [{ goalId: goal.id, source: 'tool', at: NOW }], t.db)
        await sessionGoalRepo.link(other.id, [{ goalId: unrelated.id, source: 'tool', at: NOW }], t.db)
        await sessionRepo.setSummary(old.id, 'Drilled 20 kanji.', at('2026-12-01T10:00:00Z'), t.db)
        await sessionRepo.setSummary(recent.id, 'Practiced て-form.', at('2026-12-07T10:00:00Z'), t.db)
        await sessionRepo.setSummary(empty.id, '', at('2026-12-05T10:00:00Z'), t.db)

        const out = await call({ goal_id: goal.id }, user.id, fresh.id)
        const result = out.result as { count: number; conversations: Record<string, unknown>[] }
        expect(result.conversations).toEqual([
            {
                session_id: recent.id,
                title: 'て-form practice',
                last_message: '2026-12-08',
                summary: 'Practiced て-form. (written before the latest messages)',
            },
            { session_id: empty.id, title: 'Small talk', last_message: '2026-12-05', summary: 'nothing goal-related to keep' },
            { session_id: old.id, title: 'Kanji drills', last_message: '2026-12-01', summary: 'Drilled 20 kanji.' },
        ])

        const display = describeToolCall({ name: 'list_goal_conversations', arguments: {}, result: out.result, ok: true, errorCode: null })
        expect(display.fields[0]).toEqual({ label: '2026-12-08', value: 'て-form practice' })

        const limited = await call({ goal_id: goal.id, limit: 1 })
        expect((limited.result as { conversations: unknown[] }).conversations).toHaveLength(1)
    })

    it('says so when there are none, and hides other users\' goals', async () => {
        const goal = await newGoal()
        expect((await call({ goal_id: goal.id })).result).toMatchObject({ count: 0, note: expect.any(String) })
        const stranger = await insertTestUser(t.db)
        expect((await call({ goal_id: goal.id }, stranger.id)).result).toMatchObject({ error: { code: 'not_found' } })
    })
})
