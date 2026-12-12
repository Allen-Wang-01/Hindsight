import { describe, expect, it } from 'vitest'
import { computeRuleCards, type GoalRuleInput } from '../../domain/feedRules.js'

const NOW = new Date('2026-12-12T10:00:00Z')

function daysAgo(n: number): Date {
    return new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000)
}

type Overrides = Partial<Omit<GoalRuleInput, 'goal'>> & { goal?: Partial<GoalRuleInput['goal']> }

function goal(overrides: Overrides = {}): GoalRuleInput {
    return {
        goal: {
            id: 'g1',
            title: 'JLPT N3',
            type: 'learning',
            lifecycle: 'active',
            dueDate: null,
            createdAt: daysAgo(30),
            ...overrides.goal,
        },
        milestones: overrides.milestones ?? [],
        openTodos: overrides.openTodos ?? [],
        openBlockers: overrides.openBlockers ?? [],
        lastProgressAt: overrides.lastProgressAt === undefined ? daysAgo(1) : overrides.lastProgressAt,
    }
}

describe('computeRuleCards', () => {
    it('raises nothing for a healthy goal', () => {
        expect(computeRuleCards([goal()], NOW)).toEqual([])
    })

    it('skips goals that are not active', () => {
        const done = goal({ goal: { lifecycle: 'completed', dueDate: '2026-01-01' }, lastProgressAt: daysAgo(100) })
        expect(computeRuleCards([done], NOW)).toEqual([])
    })

    it('raises a stalled card keyed by the day of the last progress', () => {
        const [card] = computeRuleCards([goal({ lastProgressAt: daysAgo(9) })], NOW)
        expect(card).toMatchObject({
            kind: 'stalled',
            dedupeKey: 'stalled:g1:2026-12-03',
            facts: { goalTitle: 'JLPT N3', idleDays: 9, since: 'progress' },
        })
    })

    it('keys a stalled card by the creation day when there is no progress', () => {
        const [card] = computeRuleCards([goal({ lastProgressAt: null, goal: { createdAt: daysAgo(8) } })], NOW)
        expect(card).toMatchObject({ dedupeKey: 'stalled:g1:2026-12-04', facts: { since: 'created' } })
    })

    it('raises overdue cards for the goal and its milestones', () => {
        const cards = computeRuleCards(
            [
                goal({
                    goal: { dueDate: '2026-12-10' },
                    milestones: [
                        { id: 'm1', title: 'Grammar', dueDate: '2026-12-01', status: 'pending' },
                        { id: 'm2', title: 'Vocab', dueDate: '2026-11-01', status: 'done' },
                    ],
                }),
            ],
            NOW,
        )
        expect(cards.map((c) => c.dedupeKey)).toEqual(['goal_overdue:g1:2026-12-10', 'milestone_overdue:m1:2026-12-01'])
        expect(cards[0]?.facts).toMatchObject({ daysOverdue: 2 })
        expect(cards[1]?.facts).toMatchObject({ milestoneTitle: 'Grammar', daysOverdue: 11 })
    })

    it('raises a due-soon card only within 3 days and with open todos', () => {
        const milestones = [
            { id: 'm1', title: 'Grammar', dueDate: '2026-12-15', status: 'pending' as const },
            { id: 'm2', title: 'Vocab', dueDate: '2026-12-16', status: 'pending' as const },
            { id: 'm3', title: 'Reading', dueDate: '2026-12-13', status: 'pending' as const },
        ]
        const cards = computeRuleCards(
            [goal({ milestones, openTodos: [{ milestoneId: 'm1' }, { milestoneId: 'm1' }, { milestoneId: 'm2' }] })],
            NOW,
        )
        expect(cards).toHaveLength(1)
        expect(cards[0]).toMatchObject({
            kind: 'milestone_due_soon',
            dedupeKey: 'milestone_due_soon:m1:2026-12-15',
            facts: { daysLeft: 3, openTodos: 2 },
        })
    })

    it('raises a blocker card at 3 occurrences and again at 6', () => {
        const at = (count: number) =>
            computeRuleCards([goal({ openBlockers: [{ id: 'b1', title: 'Te-form', occurrenceCount: count }] })], NOW)
        expect(at(2)).toEqual([])
        expect(at(3)[0]?.dedupeKey).toBe('repeated_blocker:b1:3')
        expect(at(5)[0]?.dedupeKey).toBe('repeated_blocker:b1:3')
        expect(at(6)[0]?.dedupeKey).toBe('repeated_blocker:b1:6')
    })
})
