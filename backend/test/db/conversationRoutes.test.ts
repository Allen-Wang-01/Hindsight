process.env.ACCESS_TOKEN_SECRET = 'test-access-secret'
process.env.REFRESH_TOKEN_SECRET = 'test-refresh-secret'

import cookieParser from 'cookie-parser'
import { eq } from 'drizzle-orm'
import express from 'express'
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SILENT_LOGGER, type AgentClient } from '../../agent/loop.js'
import type { AgentSseEvent } from '../../agent/sseEvents.js'
import { sessions, type User } from '../../db/schema/index.js'
import type { TitleClient } from '../../services/sessionTitleService.js'
import { createFakeAgentClient, type ScriptedTurn } from '../helpers/fakeAgentClient.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))
vi.mock('../../middleware/rateLimiters.js', () => {
    const pass = (_req: unknown, _res: unknown, next: () => void) => next()
    return { apiRateLimiter: pass, agentRunRateLimiter: pass, agentStreamRateLimiter: pass }
})

const { createConversationRouter } = await import('../../routes/conversations.js')
const registry = await import('../../agent/runRegistry.js')
const conversations = await import('../../services/conversationService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')

let t: TestDb
let user: User
let other: User
let app: express.Express

/** Each model request goes to the current script; `gate`, when set, is awaited first. */
let script = createFakeAgentClient([])
let gate: Promise<void> | null = null
const client: AgentClient = {
    responses: {
        create: async (req) => {
            if (gate) await gate
            return script.client.responses.create(req)
        },
    },
}

/** Title calls answer with `titleAnswer`, or throw it when it is an Error. */
let titleAnswer: string | Error = 'A title'
const titleCreate = vi.fn<TitleClient['responses']['create']>(async () => {
    if (titleAnswer instanceof Error) throw titleAnswer
    return { output_text: titleAnswer }
})
const titleClient: TitleClient = { responses: { create: titleCreate } }

beforeAll(async () => {
    t = await createTestDb()
    app = express()
    app.use(cookieParser())
    app.use(express.json())
    app.use(
        '/api/conversations',
        createConversationRouter({ db: t.db, client, titleClient, logger: SILENT_LOGGER, trace: false }),
    )
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    registry.resetRegistry()
    gate = null
    titleAnswer = 'A title'
    titleCreate.mockClear()
    user = await insertTestUser(t.db)
    other = await insertTestUser(t.db)
})

afterEach(() => {
    vi.unstubAllEnvs()
})

function bearer(u: User) {
    return `Bearer ${jwt.sign({ userId: u.id }, process.env.ACCESS_TOKEN_SECRET!)}`
}

function refreshCookie(u: User) {
    return `refreshToken=${jwt.sign({ userId: u.id }, process.env.REFRESH_TOKEN_SECRET!)}`
}

function post(body: Record<string, unknown>, as: User = user) {
    return request(app).post('/api/conversations/messages').set('Authorization', bearer(as)).send(body)
}

function get(path: string, as: User = user) {
    return request(app).get(`/api/conversations${path}`).set('Authorization', bearer(as))
}

/** Reads the whole stream; it ends when the run finishes. */
async function streamEvents(runId: string, as: User = user): Promise<AgentSseEvent[]> {
    const res = await request(app)
        .get(`/api/conversations/runs/${runId}/stream`)
        .set('Cookie', refreshCookie(as))
        .buffer(true)
        .parse((response, callback) => {
            let data = ''
            response.on('data', (chunk: Buffer) => {
                data += chunk.toString()
            })
            response.on('end', () => callback(null, data))
        })
    return (res.body as string)
        .split('\n\n')
        .filter((chunk) => chunk.startsWith('data: '))
        .map((chunk) => JSON.parse(chunk.slice('data: '.length)) as AgentSseEvent)
}

/** The run's done or failed event. */
function terminal(events: AgentSseEvent[]) {
    return events.find((e) => e.type === 'done' || e.type === 'failed')
}

function setScript(turns: ScriptedTurn[]) {
    script = createFakeAgentClient(turns)
}

async function sessionCount() {
    return (await t.db.select().from(sessions)).length
}

const CREATE_GOAL = {
    name: 'create_goal',
    args: { type: 'learning', title: 'JLPT N3' },
}

describe('POST /messages and the stream', () => {
    it('starts a session, streams the run, and saves the reply', async () => {
        setScript([{ text: 'Creating it.', calls: [CREATE_GOAL] }, { text: 'Your goal is set up.' }])

        const res = await post({ text: 'I want to pass JLPT N3' })
        expect(res.status).toBe(202)
        const { sessionId, runId, streamUrl } = res.body
        expect(streamUrl).toBe(`/api/conversations/runs/${runId}/stream`)

        const events = await streamEvents(runId)
        expect(events[0]).toMatchObject({ type: 'run_started', runId, sessionId })
        expect(terminal(events)).toMatchObject({ type: 'done', stopReason: 'model_done' })
        expect(events.some((e) => e.type === 'tool_end' && e.call.name === 'create_goal')).toBe(true)

        const session = await get(`/${sessionId}`)
        expect(session.status).toBe(200)
        expect(session.body.session).toMatchObject({ id: sessionId, activeRunId: null })
        expect(session.body.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
            ['user', 'I want to pass JLPT N3'],
            ['assistant', 'Your goal is set up.'],
        ])
        const call = session.body.messages[1].toolCalls[0]
        expect(call).toMatchObject({ name: 'create_goal', ok: true, turn: 1, seq: 0 })
        expect(call.goalId).toEqual(expect.any(String))
        expect(call).not.toHaveProperty('result')
        expect(call).toMatchObject({ proposalId: null, memoryWrite: true, durationMs: expect.any(Number) })
        expect(call.display).toMatchObject({ label: 'Created goal', target: 'JLPT N3', error: null })
        expect(session.body.messages[1].loadedGoals).toEqual([
            { goalId: call.goalId, title: 'JLPT N3', version: 1, how: 'read' },
        ])
        const toolEnd = events.find((e) => e.type === 'tool_end')
        expect(toolEnd).toMatchObject({ display: { label: 'Created goal', target: 'JLPT N3' } })
        expect(session.body.goalTitles).toEqual({ [call.goalId]: 'JLPT N3' })
        expect(session.body.proposals).toEqual([])

        const list = await get('/')
        expect(list.body.sessions.map((s: { id: string }) => s.id)).toEqual([sessionId])
    })

    it('returns the proposals its tool calls made, and marks them as not written yet', async () => {
        setScript([{ text: 'Creating it.', calls: [CREATE_GOAL] }, { text: 'Done.' }])
        const first = await post({ text: 'I want to pass JLPT N3' })
        await streamEvents(first.body.runId)
        const goalId = (await get(`/${first.body.sessionId}`)).body.messages[1].toolCalls[0].goalId as string

        setScript([
            { calls: [{ name: 'update_goal', args: { goal_id: goalId, due_date: '2027-12-01' } }] },
            { text: 'Confirm on the card.' },
        ])
        const second = await post({ sessionId: first.body.sessionId, text: 'push it to December' })
        await streamEvents(second.body.runId)

        const session = await get(`/${first.body.sessionId}`)
        const call = session.body.messages[3].toolCalls[0]
        expect(call).toMatchObject({ name: 'update_goal', memoryWrite: false, proposalId: expect.any(String) })
        expect(session.body.proposals).toEqual([
            expect.objectContaining({
                id: call.proposalId,
                goalId,
                status: 'pending',
                changes: ['due date: none → 2027-12-01'],
            }),
        ])
    })

    it('continues an existing session', async () => {
        setScript([{ text: 'Hello.' }])
        const first = await post({ text: 'hi' })
        await streamEvents(first.body.runId)

        setScript([{ text: 'Still here.' }])
        const second = await post({ sessionId: first.body.sessionId, text: 'again' })
        expect(second.status).toBe(202)
        expect(second.body.sessionId).toBe(first.body.sessionId)
        await streamEvents(second.body.runId)

        const session = await get(`/${first.body.sessionId}`)
        expect(session.body.messages).toHaveLength(4)
        expect(await sessionCount()).toBe(1)
    })

    it('reports a failed run on the stream and keeps the error reply', async () => {
        setScript([{ failToOpen: new Error('provider down') }])
        const res = await post({ text: 'hi' })
        const events = await streamEvents(res.body.runId)
        expect(terminal(events)).toEqual({ type: 'failed', message: 'provider down' })

        const session = await get(`/${res.body.sessionId}`)
        expect(session.body.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'error' })
    })

    it('rejects an empty message without creating a session', async () => {
        const res = await post({ text: '   ' })
        expect(res.status).toBe(400)
        expect(res.body.code).toBe('empty_message')
        expect(await sessionCount()).toBe(0)
    })

    it('rejects a malformed body', async () => {
        expect((await post({})).status).toBe(400)
        expect((await post({ text: 'hi', preloadGoalIds: 'g1' })).status).toBe(400)
    })

    it('returns 404 for an unknown preload goal and leaves no session', async () => {
        const res = await post({ text: 'hi', preloadGoalIds: ['missing'] })
        expect(res.status).toBe(404)
        expect(await sessionCount()).toBe(0)
    })

    it('returns 409 while another run holds the session', async () => {
        setScript([{ text: 'Hello.' }])
        const first = await post({ text: 'hi' })
        await streamEvents(first.body.runId)
        await sessionRepo.tryAcquireRun(first.body.sessionId, 'other-run', t.db)

        const res = await post({ sessionId: first.body.sessionId, text: 'again' })
        expect(res.status).toBe(409)
    })

    it("returns 404 for another user's session", async () => {
        setScript([{ text: 'Hello.' }])
        const first = await post({ text: 'hi' })
        await streamEvents(first.body.runId)

        expect((await post({ sessionId: first.body.sessionId, text: 'hi' }, other)).status).toBe(404)
        expect((await get(`/${first.body.sessionId}`, other)).status).toBe(404)
        expect((await get('/', other)).body.sessions).toEqual([])
    })

    it('returns 429 at the run limit without creating a session', async () => {
        const holds: (() => void)[] = []
        for (let i = 0; i < registry.MAX_ACTIVE_RUNS_PER_USER; i++) {
            registry.startRun({
                runId: `held-${i}`,
                userId: user.id,
                run: () => new Promise<void>((resolve) => holds.push(resolve)),
            })
        }

        const res = await post({ text: 'hi' })
        expect(res.status).toBe(429)
        expect(res.body.scope).toBe('user')
        expect(await sessionCount()).toBe(0)
        holds.forEach((release) => release())
    })

    it('requires authentication', async () => {
        const res = await request(app).post('/api/conversations/messages').send({ text: 'hi' })
        expect(res.status).toBe(401)
    })
})

describe('titles', () => {
    it('titles a new session from its first message and streams the title before the stream ends', async () => {
        titleAnswer = 'JLPT N3 plan'
        setScript([{ text: 'Sure.' }])
        const res = await post({ text: 'I want to pass JLPT N3' })
        const events = await streamEvents(res.body.runId)

        expect(events).toContainEqual({ type: 'session_title', sessionId: res.body.sessionId, title: 'JLPT N3 plan' })
        expect(titleCreate).toHaveBeenCalledTimes(1)
        expect(titleCreate.mock.calls[0]![0].input).toBe('User: I want to pass JLPT N3')

        const session = await get(`/${res.body.sessionId}`)
        expect(session.body.session.title).toBe('JLPT N3 plan')
    })

    it('waits for the reply when the first message is too short', async () => {
        setScript([{ text: 'Hello! What are you working on?' }])
        const res = await post({ text: 'hi' })
        const events = await streamEvents(res.body.runId)

        const doneAt = events.findIndex((e) => e.type === 'done')
        const titleAt = events.findIndex((e) => e.type === 'session_title')
        expect(titleAt).toBeGreaterThan(doneAt)
        expect(titleCreate.mock.calls[0]![0].input).toContain('Assistant: Hello! What are you working on?')
    })

    it('falls back to the truncated message when the title call fails', async () => {
        titleAnswer = new Error('down')
        setScript([{ text: 'Sure.' }])
        const res = await post({ text: 'Plan my study week' })
        const events = await streamEvents(res.body.runId)
        expect(events).toContainEqual(expect.objectContaining({ type: 'session_title', title: 'Plan my study week' }))
    })

    it('still titles a session whose run failed', async () => {
        setScript([{ failToOpen: new Error('provider down') }])
        const res = await post({ text: 'Plan my study week' })
        const events = await streamEvents(res.body.runId)
        expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['failed', 'session_title']))
    })

    it('does not title a continued session', async () => {
        setScript([{ text: 'Hello.' }])
        const first = await post({ text: 'Plan my study week' })
        await streamEvents(first.body.runId)
        titleCreate.mockClear()

        setScript([{ text: 'Again.' }])
        const second = await post({ sessionId: first.body.sessionId, text: 'one more thing' })
        const events = await streamEvents(second.body.runId)
        expect(events.some((e) => e.type === 'session_title')).toBe(false)
        expect(titleCreate).not.toHaveBeenCalled()
    })

    it('searches the list by title', async () => {
        for (const [text, title] of [
            ['Learn Japanese grammar', 'JLPT N3 plan'],
            ['Build the landing page', 'Website launch'],
        ] as const) {
            titleAnswer = title
            setScript([{ text: 'Ok.' }])
            const res = await post({ text })
            await streamEvents(res.body.runId)
        }

        const found = await get('/?q=jlpt')
        expect(found.body.sessions.map((s: { title: string }) => s.title)).toEqual(['JLPT N3 plan'])
        expect((await get('/?q=%25')).body.sessions).toEqual([])
        expect((await get('/?q=')).body.sessions).toHaveLength(2)
    })
})

describe('sessionRepository.setTitle', () => {
    it('never overwrites an existing title', async () => {
        const session = await sessionRepo.insert({ userId: user.id, workingSet: [] }, t.db)
        expect(await sessionRepo.setTitle(session.id, 'First', t.db)).toBe(true)
        expect(await sessionRepo.setTitle(session.id, 'Second', t.db)).toBe(false)
        const [row] = await t.db.select().from(sessions).where(eq(sessions.id, session.id))
        expect(row?.title).toBe('First')
    })
})

describe('fault injection', () => {
    it('is refused when the server has it off', async () => {
        const res = await post({ text: 'hi', faults: ['tool-error:record_progress'] })
        expect(res.status).toBe(400)
        expect(res.body.error).toBe('fault injection is off on this server')
    })

    it('rejects a fault aimed at a tool goal chat does not have', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on')
        const res = await post({ text: 'hi', faults: ['tool-error:search_evidence'] })
        expect(res.status).toBe(400)
    })

    it('fails the targeted tool call when on', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on')
        setScript([{ text: 'Creating.', calls: [CREATE_GOAL] }, { text: 'That failed.' }])
        const res = await post({ text: 'hi', faults: ['tool-error:create_goal'] })
        expect(res.status).toBe(202)
        const events = await streamEvents(res.body.runId)
        const done = terminal(events)
        expect(done).toMatchObject({ type: 'done' })
        expect(done?.type === 'done' && done.injectedFaults).toHaveLength(1)

        const session = await get(`/${res.body.sessionId}`)
        expect(session.body.messages[1].toolCalls[0]).toMatchObject({ name: 'create_goal', ok: false })
    })

    it('reports its state on /config', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on')
        const res = await get('/config')
        expect(res.body.faultInjectionEnabled).toBe(true)
        expect(res.body.toolNames).toContain('record_progress')
    })
})

describe('cancelling', () => {
    it('saves a cancelled run as aborted', async () => {
        let release!: () => void
        gate = new Promise<void>((resolve) => {
            release = resolve
        })
        setScript([{ text: 'Never mind.' }])

        const res = await post({ text: 'hi' })
        const cancel = await request(app)
            .delete(`/api/conversations/runs/${res.body.runId}`)
            .set('Authorization', bearer(user))
        expect(cancel.body).toEqual({ outcome: 'cancelled' })
        release()

        const events = await streamEvents(res.body.runId)
        expect(terminal(events)).toMatchObject({ type: 'done', stopReason: 'aborted' })
        const session = await get(`/${res.body.sessionId}`)
        expect(session.body.messages.at(-1)).toMatchObject({ stopReason: 'aborted' })
    })

    it("cannot cancel another user's run", async () => {
        const res = await request(app).delete('/api/conversations/runs/nope').set('Authorization', bearer(user))
        expect(res.status).toBe(404)
    })
})

describe('discardPreparedMessage', () => {
    it('deletes a session the message created', async () => {
        const prepared = await conversations.prepareMessage(user.id, null, 'hi', { db: t.db })
        await conversations.discardPreparedMessage(prepared, t.db)
        expect(await sessionCount()).toBe(0)
    })

    it('only releases the lock of an existing session', async () => {
        const first = await conversations.prepareMessage(user.id, null, 'hi', { db: t.db })
        await sessionRepo.releaseRun(first.session.id, first.runId, t.db)

        const second = await conversations.prepareMessage(user.id, first.session.id, 'again', { db: t.db })
        await conversations.discardPreparedMessage(second, t.db)
        const [row] = await t.db.select().from(sessions).where(eq(sessions.id, first.session.id))
        expect(row?.activeRunId).toBeNull()
    })
})
