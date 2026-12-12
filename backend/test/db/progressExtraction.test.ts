import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMBEDDING_DIMENSIONS, evidenceEmbeddings, progressEvents, sessionGoals, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { summarizeSession, parseSummaryOutput } = await import('../../services/sessionSummaryService.js')
const feed = await import('../../services/feedService.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const messageRepo = await import('../../repositories/messageRepository.js')
const suggestionRepo = await import('../../repositories/suggestionRepository.js')

const NOW = new Date('2026-12-12T10:00:00Z')
const HOUR = 60 * 60 * 1000

let t: TestDb
let user: User
let clock = NOW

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

function fakeText(output: string) {
    const create = vi.fn<(body: { input: string }) => Promise<{ output_text: string; usage: null }>>(async () => ({
        output_text: output,
        usage: null,
    }))
    return { client: { responses: { create } }, create }
}

const embed = vi.fn(async (texts: string[]) => texts.map(() => new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1)))

async function practice(text = 'Give me 5 te-form questions') {
    const session = await sessionRepo.insert({ userId: user.id }, t.db)
    await messageRepo.insertUserMessage({ sessionId: session.id, content: text, runId: 'r1', occurredAt: clock }, t.db)
    await sessionRepo.touch(session.id, clock, t.db)
    return session
}

function output(goalId: string, extra: Record<string, unknown> = {}) {
    return JSON.stringify({
        summary: 'Practised te-form; 3 of 5 right.',
        goal_ids: [goalId],
        progress: [
            {
                goal_id: goalId,
                summary: 'Practised te-form: 3 of 5 right',
                weak_points: ['て-form of 行く'],
                card_title: 'Record today’s te-form practice',
                card_body: 'You got 3 of 5 right; 行く was the hard one.',
                chat_opener: 'Let us go over te-form',
            },
        ],
        ...extra,
    })
}

const run = (sessionId: string, raw: string) =>
    summarizeSession(user.id, sessionId, { db: t.db, client: fakeText(raw).client, embed, trace: false })

describe('progress extraction', () => {
    it('links the goal, files the summary under it and raises a card that records the progress', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const session = await practice()
        const { client, create } = fakeText(output(goal.id))

        const result = await summarizeSession(user.id, session.id, { db: t.db, client, embed, trace: false })
        expect(result).toEqual({ status: 'summarized', linkedGoals: 1, cards: 1 })
        const input = create.mock.calls[0]![0].input
        expect(input).toContain(`- ${goal.id} "JLPT N3" (learning)`)
        expect(input).toContain('Already have progress recorded in this conversation: (none)')

        expect(await t.db.select().from(sessionGoals)).toEqual([
            expect.objectContaining({ sessionId: session.id, goalId: goal.id, source: 'inferred' }),
        ])
        const [evidence] = await t.db.select().from(evidenceEmbeddings)
        expect(evidence?.goalId).toBe(goal.id)

        const [card] = await feed.listFeed(user.id, { db: t.db, trace: false })
        expect(card).toMatchObject({
            source: 'extraction',
            kind: 'progress',
            title: 'Record today’s te-form practice',
            chatOpener: 'Let us go over te-form',
            actions: ['Record progress: Practised te-form: 3 of 5 right'],
        })

        expect((await feed.execute(user.id, card!.id, { db: t.db })).outcome).toBe('executed')
        const [event] = await t.db.select().from(progressEvents).where(eq(progressEvents.goalId, goal.id))
        expect(event).toMatchObject({ sourceSessionId: session.id, sourceSuggestionId: card!.id })
    })

    it('skips goals that already have progress from the conversation, and goals that are not active', async () => {
        const recorded = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const archived = await goals.createGoal(user.id, { type: 'project', title: 'Site' }, { db: t.db })
        await goals.archiveGoal(user.id, archived.id, { db: t.db })
        const session = await practice()
        await tracking.recordProgress(user.id, recorded.id, { summary: 'Did te-form' }, { db: t.db, source: { sessionId: session.id } })
        const raw = JSON.stringify({
            summary: 'Practised.',
            goal_ids: [recorded.id, archived.id, 'made-up'],
            progress: [
                { goal_id: recorded.id, summary: 'Practised te-form' },
                { goal_id: archived.id, summary: 'Worked on the site' },
                { goal_id: 'made-up', summary: 'Something' },
            ],
        })

        const { client, create } = fakeText(raw)
        expect(await summarizeSession(user.id, session.id, { db: t.db, client, embed, trace: false })).toEqual({
            status: 'summarized',
            linkedGoals: 1,
            cards: 0,
        })
        expect(create.mock.calls[0]![0].input).toContain(`Already have progress recorded in this conversation: ${recorded.id}`)
    })

    it('refreshes an open card when the conversation goes on, and leaves a handled one alone', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const session = await practice()
        await run(session.id, output(goal.id))
        const [card] = await feed.listFeed(user.id, { db: t.db, trace: false })

        clock = new Date(clock.getTime() + HOUR)
        await sessionRepo.touch(session.id, clock, t.db)
        const more = JSON.parse(output(goal.id)) as { progress: { summary: string; card_body: string }[] }
        more.progress[0]!.summary = 'Practised te-form: 8 of 10 right'
        more.progress[0]!.card_body = 'Now 8 of 10.'
        expect((await run(session.id, JSON.stringify(more))).cards).toBe(1)
        const refreshed = await suggestionRepo.findById(user.id, card!.id, t.db)
        expect(refreshed).toMatchObject({ body: 'Now 8 of 10.', actions: [{ op: 'record_progress', summary: 'Practised te-form: 8 of 10 right' }] })

        await feed.dismiss(user.id, card!.id, { reason: 'already_done' }, { db: t.db })
        clock = new Date(clock.getTime() + HOUR)
        await sessionRepo.touch(session.id, clock, t.db)
        expect((await run(session.id, output(goal.id))).cards).toBe(0)
        expect((await suggestionRepo.findById(user.id, card!.id, t.db))?.status).toBe('dismissed')
    })

    it('uses the template when the card text is missing', async () => {
        const goal = await goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3' }, { db: t.db })
        const session = await practice()
        await run(
            session.id,
            JSON.stringify({
                summary: '',
                goal_ids: [],
                progress: [{ goal_id: goal.id, summary: 'Practised te-form', weak_points: ['行く'] }],
            }),
        )
        const [card] = await feed.listFeed(user.id, { db: t.db, trace: false })
        expect(card).toMatchObject({
            title: 'Record your progress on "JLPT N3"',
            body: 'Practised te-form · Weak points: 行く',
        })
    })
})

describe('parseSummaryOutput', () => {
    it('keeps plain text as the summary, reads NONE as empty and throws on broken JSON', () => {
        expect(parseSummaryOutput('Moved the exam.')).toEqual({ summary: 'Moved the exam.', extraction: { goalIds: [], progress: [] } })
        expect(parseSummaryOutput('NONE').summary).toBe('')
        expect(parseSummaryOutput('```json\n{"summary": "x"}\n```')).toEqual({ summary: 'x', extraction: { goalIds: [], progress: [] } })
        expect(() => parseSummaryOutput('{"summary": ')).toThrow()
        expect(() => parseSummaryOutput('{"summary": 3}')).toThrow()
    })
})
