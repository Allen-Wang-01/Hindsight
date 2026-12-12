import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SILENT_LOGGER } from '../../agent/loop.js'
import { memoryChanges, progressEvents, sessions, type SuggestionAction, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createFakeAgentClient, requestText } from '../helpers/fakeAgentClient.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))
vi.mock('../../lib/trace.js', () => ({ insertTrace: vi.fn(), hashInput: (text: string) => `sha256-${text.length}` }))

const feed = await import('../../services/feedService.js')
const conversations = await import('../../services/conversationService.js')
const goals = await import('../../services/goalService.js')
const suggestionRepo = await import('../../repositories/suggestionRepository.js')
const todoRepo = await import('../../repositories/todoRepository.js')
const milestoneRepo = await import('../../repositories/milestoneRepository.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const { DomainValidationError, NotFoundError } = await import('../../services/errors.js')

const NOW = new Date('2026-12-12T10:00:00Z')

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

async function newGoal() {
    return goals.createGoal(
        user.id,
        { type: 'learning', title: 'JLPT N3', milestones: [{ title: 'Grammar', dueDate: '2026-12-20' }] },
        { db: t.db },
    )
}

async function newCard(goalId: string, actions: SuggestionAction[] | null, extra: { sourceSessionId?: string } = {}) {
    const [card] = await suggestionRepo.insertMany(
        [
            {
                userId: user.id,
                goalId,
                source: 'reflection',
                kind: 'insight',
                dedupeKey: `test:${Math.random()}`,
                title: 'Plan the grammar review',
                body: 'You missed 3 te-form questions.',
                facts: { mistakes: 3 },
                actions,
                chatOpener: 'Let us review te-form',
                raisedAt: NOW,
                ...extra,
            },
        ],
        t.db,
    )
    return card!
}

async function statusOf(id: string) {
    return (await suggestionRepo.findById(user.id, id, t.db))?.status
}

describe('execute', () => {
    it('runs every action in one go and marks the writes as from the card', async () => {
        const goal = await newGoal()
        const [milestone] = await milestoneRepo.listByGoal(goal.id, t.db)
        const card = await newCard(goal.id, [
            { op: 'add_todo', title: 'Review te-form', dueDate: '2026-12-13' },
            {
                op: 'set_milestone_due',
                milestoneId: milestone!.id,
                milestoneTitle: 'Grammar',
                dueDate: '2026-12-27',
                before: { dueDate: '2026-12-20' },
            },
        ])

        const listed = await feed.listFeed(user.id, { db: t.db, trace: false })
        expect(listed[0]?.actions).toEqual([
            'Add todo "Review te-form" (due 2026-12-13)',
            'Move milestone "Grammar" due date: 2026-12-20 → 2026-12-27',
        ])

        const result = await feed.execute(user.id, card.id, { db: t.db })
        expect(result).toMatchObject({ outcome: 'executed', id: card.id, goalId: goal.id, version: 2 })
        expect(await statusOf(card.id)).toBe('executed')
        expect((await todoRepo.listByGoal(goal.id, {}, t.db)).map((td) => td.title)).toEqual(['Review te-form'])
        const changes = await t.db.select().from(memoryChanges).where(eq(memoryChanges.goalId, goal.id))
        expect(changes.filter((c) => c.sourceSuggestionId === card.id)).toHaveLength(2)

        await expect(feed.execute(user.id, card.id, { db: t.db })).rejects.toMatchObject({ code: 'suggestion_not_active' })
    })

    it('records progress with the conversation it was inferred from', async () => {
        const goal = await newGoal()
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        const card = await newCard(goal.id, [{ op: 'record_progress', summary: 'Practised te-form' }], {
            sourceSessionId: session.id,
        })

        expect((await feed.execute(user.id, card.id, { db: t.db })).outcome).toBe('executed')
        const [event] = await t.db.select().from(progressEvents).where(eq(progressEvents.goalId, goal.id))
        expect(event).toMatchObject({ summary: 'Practised te-form', sourceSessionId: session.id, sourceSuggestionId: card.id })
    })

    it('writes nothing and marks the card stale when the goal changed', async () => {
        const goal = await newGoal()
        const [milestone] = await milestoneRepo.listByGoal(goal.id, t.db)
        const card = await newCard(goal.id, [
            { op: 'add_todo', title: 'Review te-form' },
            {
                op: 'set_milestone_due',
                milestoneId: milestone!.id,
                milestoneTitle: 'Grammar',
                dueDate: '2026-12-27',
                before: { dueDate: '2026-12-18' },
            },
        ])

        expect(await feed.execute(user.id, card.id, { db: t.db })).toMatchObject({ outcome: 'stale' })
        expect(await statusOf(card.id)).toBe('stale')
        expect(await todoRepo.listByGoal(goal.id, {}, t.db)).toEqual([])
    })

    it('marks the card stale when the goal is no longer active', async () => {
        const goal = await newGoal()
        const card = await newCard(goal.id, [{ op: 'add_todo', title: 'Review te-form' }])
        await goals.archiveGoal(user.id, goal.id, { db: t.db })
        expect(await feed.execute(user.id, card.id, { db: t.db })).toMatchObject({ outcome: 'stale' })
    })

    it('refuses cards without actions and cards of other users', async () => {
        const goal = await newGoal()
        const card = await newCard(goal.id, null)
        const other = await insertTestUser(t.db)
        await expect(feed.execute(user.id, card.id, { db: t.db })).rejects.toMatchObject({ code: 'suggestion_no_actions' })
        await expect(feed.execute(other.id, card.id, { db: t.db })).rejects.toBeInstanceOf(NotFoundError)
    })
})

describe('chat from a card', () => {
    it('opens a session with the card in context, preloads its goal and takes the card off the feed', async () => {
        const goal = await newGoal()
        const card = await newCard(goal.id, null)
        const fake = createFakeAgentClient([{ text: 'Let us start.' }, { text: 'Sure.' }])
        const opts = { client: fake.client, db: t.db, logger: SILENT_LOGGER, trace: false }

        const { sessionId, manifest } = await conversations.sendMessage(user.id, null, 'Let us review te-form', {
            ...opts,
            suggestionId: card.id,
        })
        expect(manifest.preloaded.feedCard).toBe(card.id)
        expect(manifest.preloaded.preloadedGoals).toEqual([goal.id])
        expect(requestText(fake.requests[0])).toContain('Opened from a feed card')
        expect(requestText(fake.requests[0])).toContain('You missed 3 te-form questions.')
        expect(await statusOf(card.id)).toBe('chatted')
        const [row] = await t.db.select().from(sessions).where(eq(sessions.id, sessionId))
        expect(row?.originSuggestionId).toBe(card.id)

        // The card stays in context for the rest of the conversation.
        await conversations.sendMessage(user.id, sessionId, 'And then?', opts)
        expect(requestText(fake.requests[1])).toContain('Opened from a feed card')
    })

    it('refuses a card that was already handled, before creating anything', async () => {
        const goal = await newGoal()
        const card = await newCard(goal.id, null)
        await feed.dismiss(user.id, card.id, {}, { db: t.db })
        const fake = createFakeAgentClient([{ text: 'x' }])

        await expect(
            conversations.sendMessage(user.id, null, 'hi', { client: fake.client, db: t.db, suggestionId: card.id }),
        ).rejects.toBeInstanceOf(DomainValidationError)
        expect(await t.db.select().from(sessions)).toEqual([])
    })

    it('puts the card back when the prepared message is discarded', async () => {
        const goal = await newGoal()
        const card = await newCard(goal.id, null)
        const prepared = await conversations.prepareMessage(user.id, null, 'hi', { suggestionId: card.id, db: t.db })
        expect(await statusOf(card.id)).toBe('chatted')
        await conversations.discardPreparedMessage(prepared, t.db)
        expect(await statusOf(card.id)).toBe('active')
    })
})
