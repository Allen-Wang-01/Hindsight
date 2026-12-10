import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessions, type Session, type User } from '../../db/schema/index.js'
import type { NewToolCall } from '../../repositories/messageRepository.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const sessionRepo = await import('../../repositories/sessionRepository.js')
const messageRepo = await import('../../repositories/messageRepository.js')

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
})

const at = (iso: string) => new Date(iso)

function newSession(userId = user.id): Promise<Session> {
    return sessionRepo.insert({ userId }, t.db)
}

function toolCall(turn: number, seq: number, overrides: Partial<NewToolCall> = {}) {
    return {
        turn,
        seq,
        name: 'get_goal_dossier',
        arguments: { goal_id: 'g1' },
        result: { ok: true },
        ok: true,
        durationMs: 12,
        occurredAt: at('2026-11-01T10:00:00Z'),
        ...overrides,
    }
}

describe('sessionRepository', () => {
    it('inserts with defaults and scopes reads by user', async () => {
        const session = await newSession()
        expect(session).toMatchObject({ title: null, workingSet: [], lastMessageAt: null })

        const other = await insertTestUser(t.db)
        expect(await sessionRepo.findById(user.id, session.id, t.db)).toMatchObject({ id: session.id })
        expect(await sessionRepo.findById(other.id, session.id, t.db)).toBeUndefined()
        expect(await sessionRepo.listByUser(other.id, { limit: 10 }, t.db)).toEqual([])
    })

    it('saves the run state and last message time', async () => {
        const session = await newSession()
        const entries = [
            { goalId: 'g1', version: 2, rendered: 'Goal one' },
            { goalId: 'g2', version: 1, rendered: 'Goal two' },
        ]
        await sessionRepo.saveRunState(session.id, { workingSet: entries, loadedSkills: ['learning'] }, t.db)
        await sessionRepo.touch(session.id, at('2026-11-02T08:00:00Z'), t.db)

        const row = await sessionRepo.findById(user.id, session.id, t.db)
        expect(row?.workingSet).toEqual(entries)
        expect(row?.loadedSkills).toEqual(['learning'])
        expect(row?.lastMessageAt).toEqual(at('2026-11-02T08:00:00Z'))
    })

    it('lists the most recent conversation first and empty ones last', async () => {
        const older = await newSession()
        const newer = await newSession()
        const empty = await newSession()
        await sessionRepo.touch(older.id, at('2026-11-01T08:00:00Z'), t.db)
        await sessionRepo.touch(newer.id, at('2026-11-03T08:00:00Z'), t.db)

        const list = await sessionRepo.listByUser(user.id, { limit: 10 }, t.db)
        expect(list.map((s) => s.id)).toEqual([newer.id, older.id, empty.id])
        expect(await sessionRepo.listByUser(user.id, { limit: 1 }, t.db)).toHaveLength(1)
    })
})

describe('messageRepository', () => {
    it('stores an assistant message with its tool calls and lists the conversation in order', async () => {
        const session = await newSession()
        const sameTime = at('2026-11-01T10:00:00Z')

        await messageRepo.insertUserMessage(
            { sessionId: session.id, content: 'I studied for an hour', runId: 'run-1', occurredAt: sameTime },
            t.db,
        )
        const reply = await messageRepo.insertAssistantMessage(
            {
                sessionId: session.id,
                content: 'Recorded.',
                runId: 'run-1',
                turns: [
                    { turn: 1, text: 'Let me check the goal.' },
                    { turn: 2, text: 'Recorded.' },
                ],
                stopReason: 'model_done',
                occurredAt: sameTime,
            },
            // Out of order on purpose; reads sort by (turn, seq).
            [
                toolCall(2, 0, { name: 'record_progress', goalId: 'g1', goalVersion: 3 }),
                toolCall(1, 1, { name: 'get_goal_dossier', ok: false, errorCode: 'not_found' }),
                toolCall(1, 0),
            ],
            t.db,
        )
        expect(reply.toolCalls.map((c) => [c.turn, c.seq])).toEqual([
            [1, 0],
            [1, 1],
            [2, 0],
        ])

        const history = await messageRepo.listBySession(session.id, t.db)
        expect(history.map((m) => m.role)).toEqual(['user', 'assistant'])
        expect(history[0]?.toolCalls).toEqual([])

        const assistant = history[1]
        expect(assistant).toMatchObject({
            content: 'Recorded.',
            runId: 'run-1',
            stopReason: 'model_done',
            turns: [
                { turn: 1, text: 'Let me check the goal.' },
                { turn: 2, text: 'Recorded.' },
            ],
        })
        expect(assistant?.toolCalls.map((c) => [c.turn, c.seq, c.name])).toEqual([
            [1, 0, 'get_goal_dossier'],
            [1, 1, 'get_goal_dossier'],
            [2, 0, 'record_progress'],
        ])
        expect(assistant?.toolCalls[1]).toMatchObject({ ok: false, errorCode: 'not_found' })
        expect(assistant?.toolCalls[2]).toMatchObject({ sessionId: session.id, goalId: 'g1', goalVersion: 3 })
    })

    it('keeps raw-string arguments and saves a message with no tool calls', async () => {
        const session = await newSession()
        const reply = await messageRepo.insertAssistantMessage(
            {
                sessionId: session.id,
                content: '',
                runId: 'run-2',
                turns: [],
                stopReason: 'aborted',
                occurredAt: at('2026-11-01T10:00:00Z'),
            },
            [],
            t.db,
        )
        expect(reply.toolCalls).toEqual([])

        await messageRepo.insertAssistantMessage(
            {
                sessionId: session.id,
                content: 'x',
                runId: 'run-3',
                occurredAt: at('2026-11-01T11:00:00Z'),
            },
            [toolCall(1, 0, { arguments: '{not json', ok: false, errorCode: 'invalid_argument' })],
            t.db,
        )

        const history = await messageRepo.listBySession(session.id, t.db)
        expect(history.map((m) => m.stopReason)).toEqual(['aborted', null])
        expect(history[1]?.toolCalls[0]?.arguments).toBe('{not json')
    })

    it('writes nothing when a tool call insert fails', async () => {
        const session = await newSession()
        await expect(
            messageRepo.insertAssistantMessage(
                {
                    sessionId: session.id,
                    content: 'x',
                    runId: 'run-4',
                    occurredAt: at('2026-11-01T10:00:00Z'),
                },
                // name is NOT NULL, so the whole transaction rolls back.
                [toolCall(1, 0, { name: null as never })],
                t.db,
            ),
        ).rejects.toThrow()
        expect(await messageRepo.listBySession(session.id, t.db)).toEqual([])
    })

    it('deletes messages and tool calls with their session', async () => {
        const session = await newSession()
        await messageRepo.insertAssistantMessage(
            { sessionId: session.id, content: 'x', runId: 'r', occurredAt: at('2026-11-01T10:00:00Z') },
            [toolCall(1, 0)],
            t.db,
        )
        await t.db.delete(sessions)
        expect(await messageRepo.listBySession(session.id, t.db)).toEqual([])
    })
})
