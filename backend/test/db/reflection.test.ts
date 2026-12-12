import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { reflect } = await import('../../services/reflectionService.js')
const feed = await import('../../services/feedService.js')
const goals = await import('../../services/goalService.js')
const tracking = await import('../../services/trackingService.js')
const userRepo = await import('../../repositories/userRepository.js')
const suggestionRepo = await import('../../repositories/suggestionRepository.js')
const milestoneRepo = await import('../../repositories/milestoneRepository.js')
const todoRepo = await import('../../repositories/todoRepository.js')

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

function fakeText(output: string) {
    const create = vi.fn<(body: { input: string }) => Promise<{ output_text: string; usage: null }>>(async () => ({
        output_text: output,
        usage: null,
    }))
    return { client: { responses: { create } }, create }
}

async function reflectedAt() {
    return (await userRepo.findById(user.id, t.db))?.reflectedAt ?? null
}

async function setup() {
    const goal = await goals.createGoal(
        user.id,
        {
            type: 'learning',
            title: 'JLPT N3',
            milestones: [{ title: 'Grammar', dueDate: '2026-12-20' }],
            todos: [{ title: 'Lesson 9', dueDate: '2026-12-14' }],
            notes: '## Weak points\n- te-form (3 times)',
        },
        { db: t.db },
    )
    await tracking.recordProgress(user.id, goal.id, { summary: 'Lesson 8' }, { db: t.db })
    const [milestone] = await milestoneRepo.listByGoal(goal.id, t.db)
    const [todo] = await todoRepo.listByGoal(goal.id, {}, t.db)
    return { goal, milestone: milestone!, todo: todo! }
}

function card(extra: Record<string, unknown>) {
    return {
        kind: 'insight',
        title: 'Review te-form before Lesson 9',
        body: 'te-form came up 3 times.',
        chat_opener: 'Let us review te-form',
        ...extra,
    }
}

describe('reflect', () => {
    it('raises cards with checked actions, the goal numbers and the input it was given', async () => {
        const { goal, milestone, todo } = await setup()
        const { client, create } = fakeText(
            JSON.stringify({
                cards: [
                    card({
                        goal_id: goal.id,
                        basis: { progress_event_ids: ['made-up'], session_ids: [] },
                        actions: [
                            { op: 'add_todo', title: 'Review te-form', due_date: '2026-12-13', milestone_id: milestone.id },
                            { op: 'set_todo_due', todo_id: todo.id, due_date: '2026-12-15' },
                            { op: 'set_milestone_due', milestone_id: 'made-up', due_date: '2026-12-27' },
                            { op: 'add_todo', title: 'Too late', due_date: '2026-12-01' },
                            { op: 'drop_goal' },
                        ],
                    }),
                    card({ kind: 'echo', title: 'Remember the Osaka trip', goal_id: null }),
                    card({ kind: 'plan_change', title: 'A third card', goal_id: goal.id }),
                ],
            }),
        )

        expect(await reflect(user.id, { db: t.db, client, trace: false })).toEqual({ status: 'reflected', cards: 2 })
        const input = JSON.parse(create.mock.calls[0]![0].input) as Record<string, unknown>
        expect(input).toMatchObject({ today: '2026-12-12', max_cards: 2, allowed_kinds: ['insight', 'echo', 'plan_change'] })
        expect(JSON.stringify(input['goals'])).toContain('te-form (3 times)')
        expect(await reflectedAt()).not.toBeNull()

        const cards = await feed.listFeed(user.id, { db: t.db, trace: false })
        expect(cards.map((c) => c.title)).toEqual(['Review te-form before Lesson 9', 'Remember the Osaka trip'])
        expect(cards[0]).toMatchObject({
            source: 'reflection',
            kind: 'insight',
            goal: { id: goal.id },
            facts: { goalTitle: 'JLPT N3', progressLast7Days: 1, milestonesDone: 0, milestonesTotal: 1 },
            actions: [
                'Add todo "Review te-form" (due 2026-12-13) under "Grammar"',
                'Move "Lesson 9" due date: 2026-12-14 → 2026-12-15',
            ],
        })
        const [stored] = await suggestionRepo.listRaisedSince(user.id, new Date(0), t.db).then((rows) =>
            rows.filter((r) => r.kind === 'insight'),
        )
        expect(stored?.basis).toEqual({ progressEventIds: [], sessionIds: [] })
        expect(cards[1]).toMatchObject({ goal: null, actions: null })

        expect((await feed.execute(user.id, cards[0]!.id, { db: t.db })).outcome).toBe('executed')
        expect((await todoRepo.listByGoal(goal.id, {}, t.db)).map((x) => [x.title, x.dueDate])).toEqual([
            ['Lesson 9', '2026-12-15'],
            ['Review te-form', '2026-12-13'],
        ])
    })

    it('does not call the model without room today or without active goals', async () => {
        const { client, create } = fakeText('{"cards": []}')
        expect(await reflect(user.id, { db: t.db, client, trace: false })).toEqual({ status: 'no_goals', cards: 0 })

        await setup()
        await suggestionRepo.insertMany(
            ['a', 'b', 'c'].map((k) => ({
                userId: user.id,
                source: 'rule' as const,
                kind: 'stalled',
                dedupeKey: k,
                title: k,
                body: k,
                raisedAt: NOW,
            })),
            t.db,
        )
        expect(await reflect(user.id, { db: t.db, client, trace: false })).toEqual({ status: 'no_room', cards: 0 })
        expect(create).not.toHaveBeenCalled()
        expect(await reflectedAt()).not.toBeNull()
    })

    it('leaves out kinds the user keeps dismissing as not relevant', async () => {
        const { goal } = await setup()
        for (const k of ['a', 'b', 'c']) {
            const [row] = await suggestionRepo.insertMany(
                [{ userId: user.id, source: 'reflection', kind: 'echo', dedupeKey: k, title: k, body: k, raisedAt: new Date(NOW.getTime() - 86_400_000) }],
                t.db,
            )
            await feed.dismiss(user.id, row!.id, { reason: 'not_relevant' }, { db: t.db })
        }
        const { client, create } = fakeText(JSON.stringify({ cards: [card({ kind: 'echo', goal_id: goal.id })] }))

        expect(await reflect(user.id, { db: t.db, client, trace: false })).toEqual({ status: 'reflected', cards: 0 })
        const input = JSON.parse(create.mock.calls[0]![0].input) as { allowed_kinds: string[]; feedback_last_30_days: unknown }
        expect(input.allowed_kinds).toEqual(['insight', 'plan_change'])
        expect(input.feedback_last_30_days).toEqual({ echo: { raised: 3, taken_up: 0, dismissed: { not_relevant: 3 } } })
    })

    it('throws on output it cannot read, without recording the reflection', async () => {
        await setup()
        await expect(reflect(user.id, { db: t.db, client: fakeText('not json').client, trace: false })).rejects.toThrow()
        await expect(reflect(user.id, { db: t.db, client: fakeText('{"cards": [{}]}').client, trace: false })).rejects.toThrow()
        expect(await reflectedAt()).toBeNull()
    })
})
