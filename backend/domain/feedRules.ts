// Rule cards for the feed: which situations deserve a card right now, computed from goal state alone.
import type { Blocker, Goal, Milestone, Todo } from '../db/schema/index.js'
import { addDays, daysBetween, toUtcDateString } from './dates.js'
import { computeStatus } from './goalStatus.js'

export const RULE_CARD_KINDS = [
    'goal_overdue',
    'milestone_overdue',
    'stalled',
    'milestone_due_soon',
    'repeated_blocker',
] as const
export type RuleCardKind = (typeof RULE_CARD_KINDS)[number]

/** A milestone due within this many days, with open todos, gets a card. */
export const DUE_SOON_DAYS = 3
/** A blocker gets a card at this many occurrences, and again at every multiple. */
export const BLOCKER_REPEAT_STEP = 3

export interface RuleCard {
    kind: RuleCardKind
    goalId: string
    /** Identifies this occurrence of the situation; a new occurrence gets a new key. */
    dedupeKey: string
    facts: Record<string, string | number>
    basis: { milestoneIds?: string[]; blockerIds?: string[] }
}

export interface GoalRuleInput {
    goal: Pick<Goal, 'id' | 'title' | 'type' | 'lifecycle' | 'dueDate' | 'createdAt'>
    milestones: Pick<Milestone, 'id' | 'title' | 'dueDate' | 'status'>[]
    openTodos: Pick<Todo, 'milestoneId'>[]
    openBlockers: Pick<Blocker, 'id' | 'title' | 'occurrenceCount'>[]
    lastProgressAt: Date | null
}

/** Every rule card that applies now to the given active goals. */
export function computeRuleCards(goals: GoalRuleInput[], now: Date): RuleCard[] {
    const today = toUtcDateString(now)
    const cards: RuleCard[] = []

    for (const { goal, milestones, openTodos, openBlockers, lastProgressAt } of goals) {
        if (goal.lifecycle !== 'active') continue
        const goalTitle = goal.title
        const { reasons } = computeStatus({ goal, milestones, lastProgressAt, now })

        for (const reason of reasons) {
            if (reason.code === 'goal_overdue') {
                cards.push({
                    kind: 'goal_overdue',
                    goalId: goal.id,
                    dedupeKey: `goal_overdue:${goal.id}:${reason.dueDate}`,
                    facts: { goalTitle, dueDate: reason.dueDate, daysOverdue: reason.daysOverdue },
                    basis: {},
                })
            } else if (reason.code === 'milestone_overdue') {
                cards.push({
                    kind: 'milestone_overdue',
                    goalId: goal.id,
                    dedupeKey: `milestone_overdue:${reason.milestoneId}:${reason.dueDate}`,
                    facts: {
                        goalTitle,
                        milestoneTitle: reason.title,
                        dueDate: reason.dueDate,
                        daysOverdue: reason.daysOverdue,
                    },
                    basis: { milestoneIds: [reason.milestoneId] },
                })
            } else {
                const since = reason.since === 'progress' && lastProgressAt ? lastProgressAt : goal.createdAt
                cards.push({
                    kind: 'stalled',
                    goalId: goal.id,
                    dedupeKey: `stalled:${goal.id}:${toUtcDateString(since)}`,
                    facts: { goalTitle, idleDays: reason.idleDays, since: reason.since },
                    basis: {},
                })
            }
        }

        const soonBy = addDays(today, DUE_SOON_DAYS)
        for (const m of milestones) {
            if (m.status === 'done' || m.dueDate === null || m.dueDate < today || m.dueDate > soonBy) continue
            const open = openTodos.filter((t) => t.milestoneId === m.id).length
            if (open === 0) continue
            cards.push({
                kind: 'milestone_due_soon',
                goalId: goal.id,
                dedupeKey: `milestone_due_soon:${m.id}:${m.dueDate}`,
                facts: {
                    goalTitle,
                    milestoneTitle: m.title,
                    dueDate: m.dueDate,
                    daysLeft: daysBetween(today, m.dueDate),
                    openTodos: open,
                },
                basis: { milestoneIds: [m.id] },
            })
        }

        for (const b of openBlockers) {
            if (b.occurrenceCount < BLOCKER_REPEAT_STEP) continue
            const tier = Math.floor(b.occurrenceCount / BLOCKER_REPEAT_STEP) * BLOCKER_REPEAT_STEP
            cards.push({
                kind: 'repeated_blocker',
                goalId: goal.id,
                dedupeKey: `repeated_blocker:${b.id}:${tier}`,
                facts: { goalTitle, blockerTitle: b.title, occurrences: b.occurrenceCount },
                basis: { blockerIds: [b.id] },
            })
        }
    }
    return cards
}
