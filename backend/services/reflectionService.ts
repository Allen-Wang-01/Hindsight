// Reflection: once a day, for a user who has been active, the model looks over their goals and recent
// activity and suggests at most a couple of things the assistant could do now, as feed cards.
import { z } from 'zod'
import { pg } from '../db/client.js'
import type { Suggestion, SuggestionAction } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { daysBetween, toUtcDateString } from '../domain/dates.js'
import { computeStatus } from '../domain/goalStatus.js'
import { now } from '../lib/clock.js'
import { completeText, type TextClient } from '../lib/llmText.js'
import * as blockerRepo from '../repositories/blockerRepository.js'
import * as goalNotesRepo from '../repositories/goalNotesRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import * as suggestionRepo from '../repositories/suggestionRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import * as userRepo from '../repositories/userRepository.js'
import { groupByGoal } from './dossierService.js'
import { raiseAllowance } from './feedService.js'
import { listActive as listUserMemories } from './userMemoryService.js'

export const REFLECTION_CALL_SITE = 'reflection'
export const REFLECTION_PROMPT_VERSION = 'reflection-v1'
export const REFLECTION_KINDS = ['insight', 'echo', 'plan_change'] as const
export const REFLECTION_MAX_CARDS = 2

const DAY_MS = 86_400_000
const NOTES_MAX_CHARS = 1500
const RECENT_DAYS = 7
const STATS_DAYS = 30
const HANDLED_DAYS = 14
const MAX_EVENTS = 500
const MAX_SUMMARIES = 10
const MAX_TODOS_PER_GOAL = 15
const MAX_TIMELINE_PER_GOAL = 10

const INSTRUCTIONS = [
    "You are the reflection step of a goal assistant. Once a day you look over the user's goals and recent",
    'activity and suggest at most max_cards things the assistant could do for the user now. Suggest something',
    'only when it is clearly worth the user\'s attention; an empty list is fine and often right.',
    '',
    'Kinds (use only those in allowed_kinds):',
    'insight: a pattern in the progress worth acting on (pace, consistency, what works or does not).',
    'echo: connects something from before with now (a past decision, a weak point coming back, a stated preference).',
    'plan_change: the plan no longer fits (dates, scope, order), for example because of a life circumstance.',
    '',
    'Each card: {"kind", "goal_id" (an id from goals, or null), "title" (an offer of what the assistant can do,',
    'starting with a verb, at most 60 characters), "body" (one or two sentences on why now), "chat_opener" (what',
    'the user would say to talk about it, one sentence in the user\'s voice), "basis" ({"progress_event_ids": [...],',
    '"session_ids": [...]} the entries it rests on), "actions" (optional, small concrete steps the user can accept',
    'with one click: {"op": "add_todo", "title", "due_date"?, "milestone_id"?}, {"op": "set_todo_due", "todo_id",',
    '"due_date"}, {"op": "set_milestone_due", "milestone_id", "due_date"}; ids from that goal, dates YYYY-MM-DD,',
    'not before today)}.',
    '',
    'Use only numbers that appear in the input. Do not repeat a card on the feed or one handled recently, and',
    'go easy on kinds the user rarely takes up. Write in the language the user uses in conversations and notes.',
    'Reply with only a JSON object: {"cards": [...]}.',
].join('\n')

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const rawAction = z.discriminatedUnion('op', [
    z.object({
        op: z.literal('add_todo'),
        title: z.string().trim().min(1).max(200),
        due_date: date.nullish(),
        milestone_id: z.string().nullish(),
    }),
    z.object({ op: z.literal('set_todo_due'), todo_id: z.string(), due_date: date }),
    z.object({ op: z.literal('set_milestone_due'), milestone_id: z.string(), due_date: date }),
])
const outputSchema = z.object({
    cards: z.array(
        z.object({
            kind: z.string(),
            goal_id: z.string().nullish(),
            title: z.string().trim().min(1).max(120),
            body: z.string().trim().min(1).max(600),
            chat_opener: z.string().trim().min(1).max(300),
            basis: z
                .object({
                    progress_event_ids: z.array(z.string()).optional(),
                    session_ids: z.array(z.string()).optional(),
                })
                .nullish(),
            actions: z.array(z.unknown()).nullish(),
        }),
    ),
})

export interface ReflectDeps {
    db?: Db
    client?: TextClient
    trace?: boolean
}

export interface ReflectResult {
    status: 'no_room' | 'no_goals' | 'reflected'
    cards: number
}

interface GoalState {
    id: string
    title: string
    openTodos: Map<string, { title: string; dueDate: string | null }>
    pendingMilestones: Map<string, { title: string; dueDate: string | null }>
    facts: Record<string, string | number>
}

/** Feedback per kind over the cards raised in the window. */
function feedbackOf(cards: Suggestion[]) {
    const byKind: Record<string, { raised: number; taken_up: number; dismissed: Record<string, number> }> = {}
    for (const c of cards) {
        const entry = (byKind[c.kind] ??= { raised: 0, taken_up: 0, dismissed: {} })
        entry.raised++
        if (c.status === 'executed' || c.status === 'chatted') entry.taken_up++
        if (c.status === 'dismissed') {
            const reason = c.dismissReason ?? 'no_reason'
            entry.dismissed[reason] = (entry.dismissed[reason] ?? 0) + 1
        }
    }
    return byKind
}

/** Turns a model action into a stored one, with titles and current values; null when it does not fit the goal. */
function toAction(raw: unknown, goal: GoalState, today: string): SuggestionAction | null {
    const parsed = rawAction.safeParse(raw)
    if (!parsed.success) return null
    const a = parsed.data
    if (a.op === 'add_todo') {
        if (a.due_date && a.due_date < today) return null
        const milestone = a.milestone_id ? goal.pendingMilestones.get(a.milestone_id) : undefined
        if (a.milestone_id && !milestone) return null
        return {
            op: 'add_todo',
            title: a.title,
            dueDate: a.due_date ?? null,
            milestoneId: a.milestone_id ?? null,
            milestoneTitle: milestone?.title ?? null,
        }
    }
    if (a.due_date < today) return null
    if (a.op === 'set_todo_due') {
        const todo = goal.openTodos.get(a.todo_id)
        if (!todo) return null
        return { op: 'set_todo_due', todoId: a.todo_id, todoTitle: todo.title, dueDate: a.due_date, before: { dueDate: todo.dueDate } }
    }
    const milestone = goal.pendingMilestones.get(a.milestone_id)
    if (!milestone) return null
    return {
        op: 'set_milestone_due',
        milestoneId: a.milestone_id,
        milestoneTitle: milestone.title,
        dueDate: a.due_date,
        before: { dueDate: milestone.dueDate },
    }
}

function parseOutput(raw: string): z.infer<typeof outputSchema> {
    const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    const parsed = outputSchema.safeParse(JSON.parse(text))
    if (!parsed.success) throw new Error(`reflection output did not match: ${parsed.error.message}`)
    return parsed.data
}

/**
 * Reflects for one user and raises up to 2 cards, within today's room and outside paused kinds.
 * Without room or active goals the model is not called. Records the reflection time either way.
 */
export async function reflect(userId: string, deps: ReflectDeps = {}): Promise<ReflectResult> {
    const db = deps.db ?? pg
    const at = now()
    const today = toUtcDateString(at)

    const [allowance, goals] = await Promise.all([raiseAllowance(userId, at, db), goalRepo.listByUser(userId, { lifecycle: 'active' }, db)])
    const allowedKinds = REFLECTION_KINDS.filter((k) => !allowance.paused.has(k))
    const room = Math.min(REFLECTION_MAX_CARDS, allowance.room)
    if (room === 0 || allowedKinds.length === 0) {
        await userRepo.markReflected(userId, new Date(), db)
        return { status: 'no_room', cards: 0 }
    }
    if (goals.length === 0) {
        await userRepo.markReflected(userId, new Date(), db)
        return { status: 'no_goals', cards: 0 }
    }

    const ids = goals.map((g) => g.id)
    const since = (days: number) => new Date(at.getTime() - days * DAY_MS)
    const [milestones, openTodos, openBlockers, lastProgress, notes, events, summaries, memories, recentCards] =
        await Promise.all([
            milestoneRepo.listByGoalIds(ids, db),
            todoRepo.listByGoalIds(ids, { status: 'open' }, db),
            blockerRepo.listByGoalIds(ids, { status: 'open' }, db),
            progressRepo.lastOccurredAtByGoalIds(ids, db),
            goalNotesRepo.listByGoalIds(ids, db),
            progressRepo.listByUserSince(userId, since(STATS_DAYS), MAX_EVENTS, db),
            sessionRepo.listSummarizedSinceByUser(userId, since(RECENT_DAYS), MAX_SUMMARIES, db),
            listUserMemories(userId, db),
            suggestionRepo.listRaisedSince(userId, since(STATS_DAYS), db),
        ])
    const milestonesOf = groupByGoal(milestones)
    const todosOf = groupByGoal(openTodos)
    const blockersOf = groupByGoal(openBlockers)
    const eventsOf = groupByGoal(events)
    const notesOf = new Map(notes.map((n) => [n.goalId, n.content]))
    const recentSince = since(RECENT_DAYS)

    const states = new Map<string, GoalState>()
    const goalInput = goals.map((goal) => {
        const goalMilestones = milestonesOf.get(goal.id) ?? []
        const goalTodos = todosOf.get(goal.id) ?? []
        const goalEvents = eventsOf.get(goal.id) ?? []
        const lastProgressAt = lastProgress.get(goal.id) ?? null
        const status = computeStatus({ goal, milestones: goalMilestones, lastProgressAt, now: at })
        const pending = goalMilestones.filter((m) => m.status !== 'done')
        const facts = {
            goalTitle: goal.title,
            daysSinceProgress: daysBetween(toUtcDateString(lastProgressAt ?? goal.createdAt), today),
            progressLast7Days: goalEvents.filter((e) => e.occurredAt >= recentSince).length,
            progressLast30Days: goalEvents.length,
            milestonesDone: goalMilestones.length - pending.length,
            milestonesTotal: goalMilestones.length,
        }
        states.set(goal.id, {
            id: goal.id,
            title: goal.title,
            openTodos: new Map(goalTodos.map((t) => [t.id, { title: t.title, dueDate: t.dueDate }])),
            pendingMilestones: new Map(pending.map((m) => [m.id, { title: m.title, dueDate: m.dueDate }])),
            facts,
        })
        return {
            id: goal.id,
            title: goal.title,
            type: goal.type,
            due_date: goal.dueDate,
            status: status.status,
            status_reasons: status.reasons,
            days_since_progress: facts.daysSinceProgress,
            progress_last_7_days: facts.progressLast7Days,
            progress_last_30_days: facts.progressLast30Days,
            milestones_done: facts.milestonesDone,
            milestones_total: facts.milestonesTotal,
            pending_milestones: pending.map((m) => ({ id: m.id, title: m.title, due_date: m.dueDate })),
            open_todos: goalTodos.slice(0, MAX_TODOS_PER_GOAL).map((t) => ({ id: t.id, title: t.title, due_date: t.dueDate })),
            open_blockers: (blockersOf.get(goal.id) ?? []).map((b) => ({ title: b.title, occurrences: b.occurrenceCount })),
            notes: (notesOf.get(goal.id) ?? '').slice(0, NOTES_MAX_CHARS),
            recent_progress: goalEvents
                .filter((e) => e.occurredAt >= recentSince)
                .slice(0, MAX_TIMELINE_PER_GOAL)
                .map((e) => ({ id: e.id, date: toUtcDateString(e.occurredAt), summary: e.summary })),
        }
    })

    const handledSince = since(HANDLED_DAYS)
    const input = JSON.stringify({
        today,
        max_cards: room,
        allowed_kinds: allowedKinds,
        goals: goalInput,
        about_user: memories.map((m) => m.content),
        recent_conversations: summaries.map((s) => ({
            id: s.id,
            date: s.lastMessageAt ? toUtcDateString(s.lastMessageAt) : null,
            title: s.title,
            summary: s.summary,
        })),
        cards_on_feed: recentCards
            .filter((c) => c.status === 'active' || c.status === 'snoozed')
            .map((c) => ({ kind: c.kind, title: c.title })),
        cards_recently_handled: recentCards
            .filter((c) => c.status !== 'active' && c.status !== 'snoozed' && c.raisedAt >= handledSince)
            .map((c) => ({ kind: c.kind, title: c.title, outcome: c.status, reason: c.dismissReason, note: c.dismissNote })),
        feedback_last_30_days: feedbackOf(recentCards),
    })

    const raw = await completeText({
        callSite: REFLECTION_CALL_SITE,
        promptVersion: REFLECTION_PROMPT_VERSION,
        instructions: INSTRUCTIONS,
        input,
        userId,
        recordId: userId,
        maxOutputTokens: 2000,
        timeoutMs: 60_000,
        ...(deps.client ? { client: deps.client } : {}),
        ...(deps.trace === false ? { trace: false } : {}),
    })
    const output = parseOutput(raw)

    const sessionIds = new Set(summaries.map((s) => s.id))
    const eventIds = new Set(events.map((e) => e.id))
    const cards = output.cards
        .filter((c) => (allowedKinds as readonly string[]).includes(c.kind))
        .slice(0, room)
        .map((c, i) => {
            const goal = c.goal_id ? states.get(c.goal_id) : undefined
            const actions = goal
                ? (c.actions ?? []).map((a) => toAction(a, goal, today)).filter((a): a is SuggestionAction => a !== null)
                : []
            return {
                userId,
                goalId: goal?.id ?? null,
                source: 'reflection' as const,
                kind: c.kind,
                dedupeKey: `reflection:${at.toISOString()}:${i}`,
                title: c.title,
                body: c.body,
                chatOpener: c.chat_opener,
                facts: goal?.facts ?? {},
                basis: {
                    progressEventIds: (c.basis?.progress_event_ids ?? []).filter((id) => eventIds.has(id)),
                    sessionIds: (c.basis?.session_ids ?? []).filter((id) => sessionIds.has(id)),
                },
                actions: actions.length > 0 ? actions : null,
                raisedAt: at,
            }
        })
    const inserted = await suggestionRepo.insertMany(cards, db)
    await userRepo.markReflected(userId, new Date(), db)
    return { status: 'reflected', cards: inserted.length }
}
