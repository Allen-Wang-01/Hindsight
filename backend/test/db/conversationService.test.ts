import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SILENT_LOGGER } from '../../agent/loop.js'
import type { AgentTraceExtra } from '../../agent/runTrace.js'
import type { GoalChatManifest } from '../../services/conversationService.js'
import { memoryChanges, sessionGoals, sessions, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createFakeAgentClient, requestText, type ScriptedTurn } from '../helpers/fakeAgentClient.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

const { insertTraceMock } = vi.hoisted(() => ({ insertTraceMock: vi.fn() }))

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))
vi.mock('../../lib/trace.js', () => ({
    insertTrace: insertTraceMock,
    hashInput: (text: string) => `sha256-${text.length}`,
}))

const conversations = await import('../../services/conversationService.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const proposals = await import('../../services/proposalService.js')
const userMemory = await import('../../services/userMemoryService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const messageRepo = await import('../../repositories/messageRepository.js')
const { createFaultPlan } = await import('../../agent/faults.js')
const { ConversationRunError, DomainValidationError, NotFoundError, SessionBusyError } = await import(
    '../../services/errors.js'
)

const START = new Date('2026-11-27T10:00:00Z')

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
    insertTraceMock.mockReset()
    user = await insertTestUser(t.db)
    let ticks = 0
    setClockForTests(() => new Date(START.getTime() + ticks++ * 1000))
})

afterEach(() => {
    resetClock()
    vi.unstubAllEnvs()
})

function send(sessionId: string | null, text: string, turns: ScriptedTurn[], extra: Record<string, unknown> = {}) {
    const fake = createFakeAgentClient(turns)
    const run = conversations.sendMessage(user.id, sessionId, text, {
        client: fake.client,
        db: t.db,
        logger: SILENT_LOGGER,
        ...extra,
    })
    return { fake, run }
}

async function sessionRow(sessionId: string) {
    const [row] = await t.db.select().from(sessions).where(eq(sessions.id, sessionId))
    return row
}

const CREATE_GOAL = {
    name: 'create_goal',
    args: { type: 'learning', title: 'JLPT N3', milestones: [{ title: 'Grammar book' }] },
}

describe('sendMessage: proposals', () => {
    it('saves the proposal id on the tool call and shows pending and resolved proposals in later runs', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const complete = { name: 'set_goal_lifecycle', args: { goal_id: goal.id, action: 'complete' } }
        const first = await send(null, 'I passed, close it', [{ calls: [complete] }, { text: 'Confirm on the card.' }]).run

        const [, assistant] = await messageRepo.listBySession(first.sessionId, t.db)
        const proposalId = assistant!.toolCalls[0]!.proposalId
        expect(proposalId).toBeTruthy()
        expect((await goals.getGoal(user.id, goal.id, t.db)).lifecycle).toBe('active')

        const second = send(first.sessionId, 'one more thing', [{ text: 'Sure.' }])
        const { manifest } = await second.run
        expect(manifest.preloaded.proposals).toEqual({ pending: [proposalId], resolved: [] })
        expect(requestText(second.fake.requests[0])).toContain(`proposal ${proposalId} · goal ${goal.id} "JLPT N3"`)

        await proposals.apply(user.id, proposalId!, { via: 'card', db: t.db })
        const third = send(first.sessionId, 'thanks', [{ text: 'You are welcome.' }])
        await third.run
        const text = requestText(third.fake.requests[0])
        expect(text).toContain('Proposals waiting for confirmation (the user answers on the confirmation card or in chat):\n  (none)')
        expect(text).toMatch(/UTC via card · confirmed and applied/)
    })
})

describe('sendMessage: a full turn', () => {
    it('starts a session, runs the tools, and saves both messages, the tool calls and the working set', async () => {
        const { run } = send(null, ' I want to pass JLPT N3 ', [
            { text: 'Creating it.', calls: [CREATE_GOAL] },
            { text: 'Your goal is set up.' },
        ])
        const { sessionId, runId, result } = await run
        expect(result.stopReason).toBe('model_done')

        const history = await messageRepo.listBySession(sessionId, t.db)
        expect(history.map((m) => [m.role, m.content])).toEqual([
            ['user', 'I want to pass JLPT N3'],
            ['assistant', 'Your goal is set up.'],
        ])
        const assistant = history[1]!
        expect(assistant).toMatchObject({ runId, stopReason: 'model_done' })
        expect(assistant.turns).toEqual([
            { turn: 1, text: 'Creating it.' },
            { turn: 2, text: 'Your goal is set up.' },
        ])

        const [goal] = await goals.listGoals(user.id, {}, t.db)
        expect(assistant.toolCalls).toHaveLength(1)
        expect(assistant.toolCalls[0]).toMatchObject({
            name: 'create_goal',
            ok: true,
            goalId: goal!.id,
            goalVersion: 1,
            turn: 1,
            seq: 0,
        })
        expect((assistant.toolCalls[0]!.result as { dossier: string }).dossier).toContain('"Grammar book"')

        // The write carries the session and run as its source.
        const changes = await t.db.select().from(memoryChanges)
        expect(changes.every((c) => c.sourceSessionId === sessionId && c.sourceRunId === runId)).toBe(true)

        expect(assistant.loadedGoals).toEqual([{ goalId: goal!.id, title: 'JLPT N3', version: 1, how: 'read' }])

        const row = await sessionRow(sessionId)
        expect(row?.workingSet.map((e) => e.goalId)).toEqual([goal!.id])
        expect(row?.lastMessageAt).not.toBeNull()
        expect(row?.activeRunId).toBeNull()
    })

    it('remembers the goal in a brand-new session through the active goal list, not the old history', async () => {
        await send(null, 'I want to pass JLPT N3', [{ calls: [CREATE_GOAL] }, { text: 'Done.' }]).run

        const { fake, run } = send(null, 'How is my Japanese going?', [{ text: 'You have one goal.' }])
        const { manifest } = await run
        const text = requestText(fake.requests[0])

        expect(text).toMatch(/Active goals:\n- \S+ "JLPT N3" \(learning\) · in_progress/)
        expect(text).toContain('Working set: empty')
        expect(text).not.toContain('I want to pass JLPT N3')
        expect(manifest.preloaded.history.messages).toBe(0)
        expect(manifest.preloaded.activeGoals.total).toBe(1)
    })

    it('loads user memories in a new session, and a remembered one does not trigger goal upkeep', async () => {
        const jobs = { goalsChanged: vi.fn() }
        const first = await send(
            null,
            'I focus best in the morning',
            [
                { calls: [{ name: 'remember', args: { kind: 'preference', content: 'Focuses best in the morning' } }] },
                { text: 'Noted.' },
            ],
            { jobs },
        ).run
        expect(jobs.goalsChanged).not.toHaveBeenCalled()
        const [m] = await userMemory.listActive(user.id, t.db)
        expect(m).toMatchObject({ source: 'chat', sourceSessionId: first.sessionId })

        const { fake, run } = send(null, 'When do I study best?', [{ text: 'In the morning.' }])
        const { manifest } = await run
        const text = requestText(fake.requests[0])
        expect(text).toContain(`- ${m!.id} [preference] Focuses best in the morning`)
        expect(text.indexOf('About the user')).toBeLessThan(text.indexOf('Active goals:'))
        expect(manifest.preloaded.userMemories).toEqual({ ids: [m!.id] })
        expect(manifest.preloaded.estimatedTokens.userMemory).toBeGreaterThan(0)
    })

    it('replays the history of the same session and refreshes a dossier that changed in between', async () => {
        const first = await send(null, 'I want to pass JLPT N3', [{ calls: [CREATE_GOAL] }, { text: 'Done.' }]).run
        const [goal] = await goals.listGoals(user.id, {}, t.db)
        await tracking.recordProgress(user.id, goal!.id, { summary: 'Studied kanji on the web app' }, { db: t.db })

        const { fake, run } = send(first.sessionId, 'What did we set up?', [{ text: 'A goal with one milestone.' }])
        const { manifest } = await run
        const text = requestText(fake.requests[0])

        expect(text).toContain('] I want to pass JLPT N3')
        expect(text).toContain('create_goal {"type":"learning"')
        expect(text).toContain('Studied kanji on the web app')
        expect(manifest.preloaded.refreshedGoals).toEqual([goal!.id])
        expect(manifest.preloaded.history.messages).toBe(2)
    })

    it('loads a goal it wrote to without reading into the working set', async () => {
        const goal = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, { db: t.db })
        const { run } = send(null, 'I wrote the README', [
            { calls: [{ name: 'record_progress', args: { goal_id: goal.id, summary: 'Wrote the README' } }] },
            { text: 'Recorded.' },
        ])
        const { sessionId } = await run

        const row = await sessionRow(sessionId)
        expect(row?.workingSet).toHaveLength(1)
        expect(row?.workingSet[0]).toMatchObject({ goalId: goal.id, version: 2 })
        expect(row?.workingSet[0]?.rendered).toContain('Wrote the README')

        const [, assistant] = await messageRepo.listBySession(sessionId, t.db)
        expect(assistant?.toolCalls[0]).toMatchObject({ goalId: goal.id, goalVersion: null })
    })

    it('schedules upkeep for goals written to, not ones only read', async () => {
        const written = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, { db: t.db })
        const read = await goals.createGoal(user.id, { type: 'project', title: 'Read only' }, { db: t.db })
        const jobs = { goalsChanged: vi.fn() }
        const { run } = send(
            null,
            'I wrote the README',
            [
                {
                    calls: [
                        { name: 'get_goal_dossier', args: { goal_id: read.id } },
                        { name: 'record_progress', args: { goal_id: written.id, summary: 'Wrote the README' } },
                    ],
                },
                { text: 'Recorded.' },
            ],
            { jobs },
        )
        await run
        expect(jobs.goalsChanged).toHaveBeenCalledWith(user.id, [written.id])
    })

    it('preloads goals into a new session and rejects an unknown one before creating anything', async () => {
        const goal = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, { db: t.db })
        const { fake, run } = send(null, 'Let us talk about this one', [{ text: 'Sure.' }], {
            preloadGoalIds: [goal.id],
        })
        const { manifest, sessionId } = await run
        expect(requestText(fake.requests[0])).toContain(`Goal ${goal.id} (version 1)`)
        expect(manifest.preloaded.preloadedGoals).toEqual([goal.id])
        // A preloaded goal links the conversation even without a tool call on it.
        expect(await t.db.select().from(sessionGoals)).toEqual([
            expect.objectContaining({ sessionId, goalId: goal.id, source: 'preload' }),
        ])

        const before = await t.db.select().from(sessions)
        await expect(
            send(null, 'hi', [{ text: 'x' }], { preloadGoalIds: ['missing'] }).run,
        ).rejects.toBeInstanceOf(NotFoundError)
        expect(await t.db.select().from(sessions)).toHaveLength(before.length)
    })
})

describe('sendMessage: failures', () => {
    it('rejects an empty message and an unknown session', async () => {
        await expect(send(null, '   ', []).run).rejects.toBeInstanceOf(DomainValidationError)
        await expect(send('missing', 'hi', []).run).rejects.toBeInstanceOf(NotFoundError)
    })

    it('keeps going after an injected tool failure and records it', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on')
        const goal = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, { db: t.db })
        const progress = { name: 'record_progress', args: { goal_id: goal.id, summary: 'x' } }
        const { run } = send(null, 'I did x', [{ calls: [progress] }, { calls: [progress] }, { text: 'Recorded.' }], {
            faults: createFaultPlan([{ kind: 'tool-error', tool: 'record_progress' }]),
        })
        const { sessionId, result } = await run

        expect(result.injectedFaults).toHaveLength(1)
        const [, assistant] = await messageRepo.listBySession(sessionId, t.db)
        expect(assistant?.toolCalls.map((c) => [c.ok, c.errorCode])).toEqual([
            [false, 'internal'],
            [true, null],
        ])
    })

    it('saves a cancelled run as an aborted reply', async () => {
        const controller = new AbortController()
        const { run } = send(null, 'Hello', [{ text: 'Half a', then: () => controller.abort() }], {
            signal: controller.signal,
        })
        const { sessionId, result } = await run
        expect(result.stopReason).toBe('aborted')

        const [, assistant] = await messageRepo.listBySession(sessionId, t.db)
        expect(assistant).toMatchObject({ role: 'assistant', stopReason: 'aborted', content: 'Half a' })
        // The loop drops the cut-off turn; the saved reply keeps what was streamed.
        expect(assistant?.turns).toEqual([{ turn: 1, text: 'Half a' }])
    })

    it('keeps finished turns and their tool calls ahead of the cut-off narration', async () => {
        const controller = new AbortController()
        const { run } = send(
            null,
            'Set up my goal',
            [
                { text: 'Creating it.', calls: [CREATE_GOAL] },
                { text: 'Here is a long pl', then: () => controller.abort() },
            ],
            { signal: controller.signal },
        )
        const { sessionId } = await run

        const [, assistant] = await messageRepo.listBySession(sessionId, t.db)
        expect(assistant?.content).toBe('Here is a long pl')
        expect(assistant?.turns).toEqual([
            { turn: 1, text: 'Creating it.' },
            { turn: 2, text: 'Here is a long pl' },
        ])
        expect(assistant?.toolCalls.map((c) => c.name)).toEqual(['create_goal'])
    })

    it('saves nothing extra when cancelled before any narration', async () => {
        const controller = new AbortController()
        const { run } = send(null, 'Hello', [{ then: () => controller.abort() }], { signal: controller.signal })
        const { sessionId } = await run

        const [, assistant] = await messageRepo.listBySession(sessionId, t.db)
        expect(assistant).toMatchObject({ stopReason: 'aborted', content: '' })
        expect(assistant?.turns).toEqual([])
    })

    it('saves an error reply with the finished turns, releases the lock, and rethrows', async () => {
        const goal = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, { db: t.db })
        const first = await send(null, 'hi', [{ text: 'Hello.' }]).run

        const { run } = send(first.sessionId, 'Read it', [
            { text: 'Reading.', calls: [{ name: 'get_goal_dossier', args: { goal_id: goal.id } }] },
            { failToOpen: new Error('provider down') },
        ])
        const error = await run.catch((err: unknown) => err)
        expect(error).toBeInstanceOf(ConversationRunError)
        expect(error).toMatchObject({ sessionId: first.sessionId, message: 'run failed: provider down' })
        expect((error as Error).cause).toEqual(new Error('provider down'))

        const history = await messageRepo.listBySession(first.sessionId, t.db)
        const failed = history.at(-1)
        expect(failed).toMatchObject({ role: 'assistant', stopReason: 'error', content: '' })
        expect(failed?.turns).toEqual([{ turn: 1, text: 'Reading.' }])
        expect(failed?.toolCalls[0]).toMatchObject({ name: 'get_goal_dossier', goalVersion: 1 })
        expect((await sessionRow(first.sessionId))?.activeRunId).toBeNull()
    })

    it('reports the new session id when the very first message fails, so the next one can continue it', async () => {
        const error = (await send(null, 'Hello', [{ failToOpen: new Error('provider down') }]).run.catch(
            (err: unknown) => err,
        )) as InstanceType<typeof ConversationRunError>
        expect(error).toBeInstanceOf(ConversationRunError)

        const history = await messageRepo.listBySession(error.sessionId, t.db)
        expect(history.map((m) => [m.role, m.stopReason, m.runId])).toEqual([
            ['user', null, error.runId],
            ['assistant', 'error', error.runId],
        ])

        const { sessionId } = await send(error.sessionId, 'Again', [{ text: 'Hi.' }]).run
        expect(sessionId).toBe(error.sessionId)
        expect(await messageRepo.listBySession(sessionId, t.db)).toHaveLength(4)
    })

    it('rejects a second run while the session is busy, but takes over a stale lock', async () => {
        const first = await send(null, 'hi', [{ text: 'Hello.' }]).run
        expect(await sessionRepo.tryAcquireRun(first.sessionId, 'other-run', t.db)).toBe(true)

        await expect(send(first.sessionId, 'again', [{ text: 'x' }]).run).rejects.toBeInstanceOf(SessionBusyError)

        // Older than the lock TTL: left behind by a crashed process.
        await t.db
            .update(sessions)
            .set({ activeRunStartedAt: new Date(Date.now() - 11 * 60 * 1000) })
            .where(eq(sessions.id, first.sessionId))
        const { result } = await send(first.sessionId, 'again', [{ text: 'Back.' }]).run
        expect(result.finalText).toBe('Back.')
    })
})

describe('sendMessage: skills', () => {
    it('keeps a loaded skill in the Skills section of later runs, without repeating its text in the history', async () => {
        const first = await send(null, 'I want to learn Japanese', [
            { calls: [{ name: 'load_skill', args: { name: 'learning' } }] },
            { text: 'What level are you at?' },
        ]).run
        expect(first.manifest.preloaded.skills.map((s) => s.name)).toEqual(['core'])
        expect((await sessionRow(first.sessionId))?.loadedSkills).toEqual(['learning'])

        const second = send(first.sessionId, 'Beginner', [{ text: 'Got it.' }])
        const { manifest } = await second.run
        const text = requestText(second.fake.requests[0])
        expect(manifest.preloaded.skills.map((s) => [s.name, s.via])).toEqual([
            ['core', 'core'],
            ['learning', 'session'],
        ])
        expect(manifest.preloaded.estimatedTokens.skills).toBeGreaterThan(0)
        expect(text.split('LEARNING GOALS')).toHaveLength(2)
        expect(text).toContain('[skill text omitted here: it is in the Skills section]')
        expect(text.indexOf('===== skill: core')).toBeLessThan(text.indexOf('About the user'))
    })

    it('starts a new conversation with only the core skill', async () => {
        await send(null, 'I want to learn Japanese', [
            { calls: [{ name: 'load_skill', args: { name: 'learning' } }] },
            { text: 'Sure.' },
        ]).run
        const { fake, run } = send(null, 'Hello', [{ text: 'Hi.' }])
        const { manifest } = await run
        expect(manifest.preloaded.skills.map((s) => s.name)).toEqual(['core'])
        expect(requestText(fake.requests[0])).not.toContain('LEARNING GOALS')
    })
})

describe('sendMessage: trace', () => {
    it('writes goal chat rows with the session, the manifest once, and dossier reads, but no full results', async () => {
        const goal = await goals.createGoal(user.id, { type: 'project', title: 'Ship v1' }, { db: t.db })
        const { run } = send(null, 'Read it', [
            { calls: [{ name: 'get_goal_dossier', args: { goal_id: goal.id } }] },
            { text: 'Done.' },
        ])
        const { sessionId } = await run

        type TraceRow = {
            callSite: string
            toolCalls: Record<string, unknown>[]
            extra: AgentTraceExtra & { manifest?: GoalChatManifest }
        }
        const rows = insertTraceMock.mock.calls.map(([row]) => row as TraceRow)
        expect(rows).toHaveLength(2)
        expect(rows.every((r) => r.callSite === 'goal_chat_turn' && r.extra.sessionId === sessionId)).toBe(true)
        expect(rows.filter((r) => r.extra.manifest !== undefined)).toHaveLength(1)
        expect(rows[0]?.extra.manifest?.preloaded.activeGoals.ids).toEqual([goal.id])
        expect(rows[0]?.extra.fetched).toEqual([{ tool: 'get_goal_dossier', goalId: goal.id, version: 1 }])
        expect(rows[0]?.toolCalls[0]).not.toHaveProperty('output')
        expect(rows[0]?.toolCalls[0]).not.toHaveProperty('goal')
    })
})
