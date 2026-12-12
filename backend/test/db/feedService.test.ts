import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import type { TextClient } from '../../lib/llmText.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const feed = await import('../../services/feedService.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const messageRepo = await import('../../repositories/messageRepository.js')
const suggestionRepo = await import('../../repositories/suggestionRepository.js')
const { DomainValidationError, NotFoundError } = await import('../../services/errors.js')

const START = new Date('2026-12-01T10:00:00Z')
const DAY_MS = 86_400_000

let t: TestDb
let user: User
let clock = START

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
    setClockForTests(() => clock)
})

afterEach(() => {
    resetClock()
})

function advance(days: number) {
    clock = new Date(clock.getTime() + days * DAY_MS)
}

function newGoal(title = 'JLPT N3') {
    return goals.createGoal(user.id, { type: 'learning', title }, { db: t.db })
}

function fakeClient(output: string): TextClient & { calls: number } {
    const client = {
        calls: 0,
        responses: {
            create: async () => {
                client.calls++
                return { output_text: output }
            },
        },
    }
    return client
}

const list = (deps: Parameters<typeof feed.listFeed>[1] = {}) => feed.listFeed(user.id, { db: t.db, trace: false, ...deps })

describe('listFeed', () => {
    it('raises a stalled card once, with template wording when there are no messages', async () => {
        const goal = await newGoal()
        advance(9)
        const client = fakeClient('[]')

        const cards = await list({ client })
        expect(cards).toHaveLength(1)
        expect(cards[0]).toMatchObject({
            kind: 'stalled',
            source: 'rule',
            goal: { id: goal.id, title: 'JLPT N3' },
            title: 'Get "JLPT N3" moving again',
            facts: { idleDays: 9, since: 'created' },
        })
        expect(client.calls).toBe(0)

        expect(await list()).toEqual(cards)
    })

    it('resolves the card when progress arrives', async () => {
        const goal = await newGoal()
        advance(9)
        const [card] = await list()
        await tracking.recordProgress(user.id, goal.id, { summary: 'Lesson 1' }, { db: t.db })

        expect(await list()).toEqual([])
        expect((await suggestionRepo.findById(user.id, card!.id, t.db))?.status).toBe('resolved')
    })

    it('does not raise a dismissed occurrence again, but raises the next one', async () => {
        const goal = await newGoal()
        advance(9)
        const [card] = await list()
        await feed.dismiss(user.id, card!.id, { reason: 'already_done' }, { db: t.db })
        expect(await list()).toEqual([])

        await tracking.recordProgress(user.id, goal.id, { summary: 'Lesson 1' }, { db: t.db })
        advance(8)
        const next = await list()
        expect(next).toHaveLength(1)
        expect(next[0]!.id).not.toBe(card!.id)
    })

    it('brings a snoozed card back after 3 days', async () => {
        await newGoal()
        advance(9)
        const [card] = await list()
        expect(await feed.dismiss(user.id, card!.id, { reason: 'not_now' }, { db: t.db })).toEqual({
            id: card!.id,
            status: 'snoozed',
        })
        advance(2)
        expect(await list()).toEqual([])
        advance(1)
        expect((await list()).map((c) => c.id)).toEqual([card!.id])
    })

    it('raises at most 3 new cards a day', async () => {
        for (const title of ['A', 'B', 'C', 'D']) await newGoal(title)
        advance(9)
        expect(await list()).toHaveLength(3)
        advance(1)
        expect(await list()).toHaveLength(4)
    })

    it('pauses a kind dismissed as not relevant 3 times in 30 days', async () => {
        for (const title of ['A', 'B', 'C', 'D']) await newGoal(title)
        advance(9)
        for (const card of await list()) {
            await feed.dismiss(user.id, card.id, { reason: 'not_relevant' }, { db: t.db })
        }
        advance(1)
        expect(await list()).toEqual([])
        advance(14)
        expect(await list()).toHaveLength(1)
    })

    it('uses the model wording in the user language when it keeps the numbers', async () => {
        await newGoal()
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        await messageRepo.insertUserMessage({ sessionId: session.id, content: '今天有点忙', occurredAt: clock }, t.db)
        advance(9)
        const client = fakeClient(
            JSON.stringify([{ ref: 0, title: '重启 JLPT N3', body: '已经 9 天没有进展了。', chat_opener: '帮我重新开始吧' }]),
        )

        const [card] = await list({ client })
        expect(client.calls).toBe(1)
        expect(card).toMatchObject({ title: '重启 JLPT N3', body: '已经 9 天没有进展了。', chatOpener: '帮我重新开始吧' })
    })

    it('falls back to the template when the wording drops a number or the call fails', async () => {
        await newGoal()
        const session = await sessionRepo.insert({ userId: user.id }, t.db)
        await messageRepo.insertUserMessage({ sessionId: session.id, content: 'busy week', occurredAt: clock }, t.db)
        advance(9)
        const dropped = fakeClient(JSON.stringify([{ ref: 0, title: 'Restart', body: 'It has been a while.', chat_opener: 'Hi' }]))
        expect((await list({ client: dropped }))[0]?.title).toBe('Get "JLPT N3" moving again')

        await newGoal('B')
        advance(8)
        const failing: TextClient = {
            responses: {
                create: async () => {
                    throw new Error('down')
                },
            },
        }
        const cards = await list({ client: failing })
        expect(cards.map((c) => c.title)).toContain('Get "B" moving again')
    })

    it('retires cards of goals that are no longer active', async () => {
        const goal = await newGoal()
        advance(9)
        const [card] = await list()
        await goals.archiveGoal(user.id, goal.id, { db: t.db })
        expect(await list()).toEqual([])
        expect((await suggestionRepo.findById(user.id, card!.id, t.db))?.status).toBe('resolved')
    })
})

describe('pickVisible', () => {
    it('keeps priority order, 2 per goal and 5 in all', () => {
        const at = new Date()
        const card = (kind: string, goalId: string) => ({ source: 'rule' as const, kind, goalId, raisedAt: at })
        const picked = feed.pickVisible([
            card('repeated_blocker', 'g1'),
            card('stalled', 'g1'),
            card('goal_overdue', 'g1'),
            card('stalled', 'g2'),
            card('stalled', 'g3'),
            card('stalled', 'g4'),
            card('stalled', 'g5'),
        ])
        expect(picked.map((c) => `${c.kind}:${c.goalId}`)).toEqual([
            'goal_overdue:g1',
            'stalled:g1',
            'stalled:g2',
            'stalled:g3',
            'stalled:g4',
        ])
    })
})

describe('dismiss', () => {
    it('rejects bad input, unknown cards and cards that are no longer active', async () => {
        await newGoal()
        advance(9)
        const [card] = await list()
        const other = await insertTestUser(t.db)

        await expect(feed.dismiss(user.id, card!.id, { reason: 'bored' }, { db: t.db })).rejects.toBeInstanceOf(
            DomainValidationError,
        )
        await expect(feed.dismiss(other.id, card!.id, {}, { db: t.db })).rejects.toBeInstanceOf(NotFoundError)

        expect(await feed.dismiss(user.id, card!.id, { note: '  later  ' }, { db: t.db })).toEqual({
            id: card!.id,
            status: 'dismissed',
        })
        expect((await suggestionRepo.findById(user.id, card!.id, t.db))?.dismissNote).toBe('later')
        await expect(feed.dismiss(user.id, card!.id, {}, { db: t.db })).rejects.toMatchObject({
            code: 'suggestion_not_active',
        })
    })
})
