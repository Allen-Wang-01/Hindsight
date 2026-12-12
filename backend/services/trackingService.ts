import { pg } from '../db/client.js'
import type { Blocker, Goal, ProgressEvent, Todo } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { addDays, daysBetween, toUtcDateString, weekOf } from '../domain/dates.js'
import { computeStatus, type StatusResult } from '../domain/goalStatus.js'
import { now } from '../lib/clock.js'
import * as activityRepo from '../repositories/activityRepository.js'
import * as blockerRepo from '../repositories/blockerRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import { listGoalCards } from './dossierService.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import {
    mutateGoal,
    sourceColumns,
    type ChangeDraft,
    type MutationContext,
    type MutationOptions,
    type MutationOutcome,
    type Source,
} from './goalMutation.js'
import { optionalText, requireTitle } from './validate.js'

export const DEFAULT_ACTIVITY_LIMIT = 20
export const MAX_ACTIVITY_LIMIT = 100

// ---------- progress ----------

/** Records a progress event. occurredAt defaults to now and may be in the past, not the future. */
export async function recordProgress(
    userId: string,
    goalId: string,
    input: { summary: string; details?: Record<string, unknown>; occurredAt?: Date },
    opts: MutationOptions = {},
): Promise<ProgressEvent> {
    const { result } = await mutateGoal(userId, goalId, opts, (ctx) => applyRecordProgress(ctx, input, opts.source))
    return result
}

/** Writes a progress event. Runs inside a mutateGoal callback. */
export async function applyRecordProgress(
    ctx: MutationContext,
    input: { summary: string; details?: Record<string, unknown>; occurredAt?: Date },
    source: Source | undefined,
): Promise<MutationOutcome<ProgressEvent>> {
    const { tx, goal, at } = ctx
    const summary = requireTitle(input.summary, 'summary')
    const occurredAt = input.occurredAt ?? at
    if (occurredAt > at) {
        throw new DomainValidationError('invalid_date', 'Progress cannot be in the future')
    }
    const event = await progressRepo.insert(
        {
            goalId: goal.id,
            userId: goal.userId,
            kind: 'progress',
            summary,
            details: input.details ?? {},
            occurredAt,
            ...sourceColumns(source),
            sourceSuggestionId: source?.suggestionId ?? null,
        },
        tx,
    )
    return { result: event, changes: [], touched: true }
}

/**
 * Rewrites the summary of a progress entry recorded earlier in the same conversation, so one
 * ongoing activity stays one entry. The time stays; no memory change is logged.
 */
export async function continueProgress(
    userId: string,
    goalId: string,
    eventId: string,
    input: { summary: string },
    opts: MutationOptions = {},
): Promise<ProgressEvent> {
    const summary = requireTitle(input.summary, 'summary')
    const sessionId = opts.source?.sessionId
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal }) => {
        const event = await progressRepo.findById(goal.id, eventId, tx)
        if (!event) throw new NotFoundError('progress_event', eventId)
        if (event.kind !== 'progress' || !sessionId || event.sourceSessionId !== sessionId || event.summarizedAt) {
            throw new DomainValidationError(
                'progress_not_continuable',
                'Only a progress entry recorded in this conversation, and not yet folded into the summary, can be ' +
                    'continued. Record a new entry instead.',
            )
        }
        if (summary === event.summary) return { result: event, changes: [] }
        const updated = await progressRepo.update(goal.id, event.id, { summary }, tx)
        return { result: updated!, changes: [], touched: true }
    })
    return result
}

/**
 * Fixes a recorded progress event's summary or time. The old values go to memory_changes as a
 * correction. Completion events are corrected by reopening the todo or milestone instead.
 */
export async function correctProgress(
    userId: string,
    goalId: string,
    eventId: string,
    input: { summary?: string; occurredAt?: Date },
    opts: MutationOptions = {},
): Promise<{ event: ProgressEvent; before: ProgressEvent }> {
    const patch: { summary?: string; occurredAt?: Date } = {}
    if (input.summary !== undefined) patch.summary = requireTitle(input.summary, 'summary')
    if (input.occurredAt !== undefined) patch.occurredAt = input.occurredAt
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal, at }) => {
        const event = await progressRepo.findById(goal.id, eventId, tx)
        if (!event) throw new NotFoundError('progress_event', eventId)
        if (event.kind !== 'progress') {
            throw new DomainValidationError('not_correctable', 'Only recorded progress can be corrected')
        }
        if (patch.occurredAt && patch.occurredAt > at) {
            throw new DomainValidationError('invalid_date', 'Progress cannot be in the future')
        }
        const changes: ChangeDraft[] = []
        if (patch.summary !== undefined && patch.summary !== event.summary) {
            changes.push({
                entity: 'progress_event',
                entityId: event.id,
                kind: 'correction',
                field: 'summary',
                oldValue: event.summary,
                newValue: patch.summary,
            })
        }
        if (patch.occurredAt !== undefined && patch.occurredAt.getTime() !== event.occurredAt.getTime()) {
            changes.push({
                entity: 'progress_event',
                entityId: event.id,
                kind: 'correction',
                field: 'occurredAt',
                oldValue: event.occurredAt.toISOString(),
                newValue: patch.occurredAt.toISOString(),
            })
        }
        if (changes.length === 0) return { result: { event, before: event }, changes }
        const fields = new Set(changes.map((c) => c.field))
        const updated = await progressRepo.update(
            goal.id,
            event.id,
            {
                ...(fields.has('summary') ? { summary: patch.summary! } : {}),
                ...(fields.has('occurredAt') ? { occurredAt: patch.occurredAt! } : {}),
            },
            tx,
        )
        return { result: { event: updated!, before: event }, changes }
    })
    return result
}

// ---------- todos ----------

/** Checks off an open todo and logs a todo_done event. No-op if already done. */
export async function completeTodo(
    userId: string,
    goalId: string,
    todoId: string,
    opts: MutationOptions = {},
): Promise<Todo> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal, at }) => {
        const todo = await todoRepo.findById(goal.id, todoId, tx)
        if (!todo) throw new NotFoundError('todo', todoId)
        if (todo.status === 'done') return { result: todo, changes: [] }
        if (todo.status !== 'open') throw new DomainValidationError('todo_not_open', 'Only open todos can be completed')

        const updated = await todoRepo.update(goal.id, todo.id, { status: 'done', completedAt: at }, tx)
        await progressRepo.insert(
            {
                goalId: goal.id,
                userId,
                kind: 'todo_done',
                summary: `Completed todo: ${todo.title}`,
                todoId: todo.id,
                occurredAt: at,
                ...sourceColumns(opts.source),
            },
            tx,
        )
        return { result: updated!, changes: [], touched: true }
    })
    return result
}

/** Moves a done or dropped todo back to open; unchecking removes its todo_done event. No-op if open. */
export async function reopenTodo(
    userId: string,
    goalId: string,
    todoId: string,
    opts: MutationOptions = {},
): Promise<Todo> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal }) => {
        const todo = await todoRepo.findById(goal.id, todoId, tx)
        if (!todo) throw new NotFoundError('todo', todoId)
        if (todo.status === 'open') return { result: todo, changes: [] }

        if (todo.status === 'done') await progressRepo.deleteTodoDoneEvents(goal.id, todo.id, tx)
        const updated = await todoRepo.update(goal.id, todo.id, { status: 'open', completedAt: null }, tx)
        return {
            result: updated!,
            changes: [{ entity: 'todo', entityId: todo.id, kind: 'update', field: 'status', oldValue: todo.status, newValue: 'open' }],
        }
    })
    return result
}

// ---------- blockers ----------

export type ReportBlockerInput =
    | { blockerId: string }
    | { title: string; description?: string | null }

/** Adds one occurrence to an existing blocker (reopening it if resolved), or creates a new one. */
export async function reportBlocker(
    userId: string,
    goalId: string,
    input: ReportBlockerInput,
    opts: MutationOptions = {},
): Promise<Blocker> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal, at }) => {
        if ('blockerId' in input) {
            const blocker = await blockerRepo.findById(goal.id, input.blockerId, tx)
            if (!blocker) throw new NotFoundError('blocker', input.blockerId)
            const updated = await blockerRepo.recordOccurrence(goal.id, blocker.id, at, tx)
            const changes: ChangeDraft[] = [
                {
                    entity: 'blocker',
                    entityId: blocker.id,
                    kind: 'update',
                    field: 'occurrenceCount',
                    oldValue: blocker.occurrenceCount,
                    newValue: updated!.occurrenceCount,
                },
            ]
            if (blocker.status === 'resolved') {
                changes.push({ entity: 'blocker', entityId: blocker.id, kind: 'update', field: 'status', oldValue: 'resolved', newValue: 'open' })
            }
            return { result: updated!, changes }
        }

        const title = requireTitle(input.title)
        const description = optionalText(input.description) ?? null
        const blocker = await blockerRepo.insert(
            { goalId: goal.id, title, description, firstSeenAt: at, lastSeenAt: at, ...sourceColumns(opts.source) },
            tx,
        )
        return {
            result: blocker,
            changes: [{ entity: 'blocker', entityId: blocker.id, kind: 'create', newValue: { title, description } }],
        }
    })
    return result
}

/** Marks a blocker resolved. No-op if already resolved. */
export async function resolveBlocker(
    userId: string,
    goalId: string,
    blockerId: string,
    opts: MutationOptions = {},
): Promise<Blocker> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal, at }) => {
        const blocker = await blockerRepo.findById(goal.id, blockerId, tx)
        if (!blocker) throw new NotFoundError('blocker', blockerId)
        if (blocker.status === 'resolved') return { result: blocker, changes: [] }
        const updated = await blockerRepo.update(goal.id, blocker.id, { status: 'resolved', resolvedAt: at }, tx)
        return {
            result: updated!,
            changes: [{ entity: 'blocker', entityId: blocker.id, kind: 'update', field: 'status', oldValue: 'open', newValue: 'resolved' }],
        }
    })
    return result
}

// ---------- reads ----------

async function requireGoal(userId: string, goalId: string, db: Db) {
    const goal = await goalRepo.findById(userId, goalId, db)
    if (!goal) throw new NotFoundError('goal', goalId)
    return goal
}

export async function getActivity(
    userId: string,
    goalId: string,
    opts: { limit?: number; cursor?: activityRepo.ActivityCursor } = {},
    db: Db = pg,
): Promise<activityRepo.ActivityPage> {
    const goal = await requireGoal(userId, goalId, db)
    const limit = Math.min(Math.max(opts.limit ?? DEFAULT_ACTIVITY_LIMIT, 1), MAX_ACTIVITY_LIMIT)
    return activityRepo.listByGoal(goal.id, { limit, ...(opts.cursor ? { cursor: opts.cursor } : {}) }, db)
}

/** Days ahead the week overview looks for milestones. */
export const UPCOMING_MILESTONE_DAYS = 14

export interface WeekOverview {
    weekStart: string
    weekEnd: string
    today: string
    /** Open todos due this week or overdue, and dated todos completed this week. */
    todos: todoRepo.TodoWithGoal[]
    /** Open todos with no due date, and undated todos completed this week. */
    undatedTodos: todoRepo.TodoWithGoal[]
    /** Pending milestones overdue or due within UPCOMING_MILESTONE_DAYS. Negative daysUntilDue = overdue. */
    upcomingMilestones: (milestoneRepo.MilestoneWithGoal & { daysUntilDue: number })[]
    /** One row per active goal. */
    goals: {
        goal: Pick<Goal, 'id' | 'title' | 'type'>
        status: StatusResult
        milestoneProgress: { done: number; total: number }
        progressThisWeek: number
    }[]
}

/** The current UTC week (Monday to Sunday) across the user's active goals. */
export async function getWeekOverview(userId: string, db: Db = pg): Promise<WeekOverview> {
    const today = toUtcDateString(now())
    const { start, end } = weekOf(today)
    const weekStartAt = new Date(`${start}T00:00:00Z`)

    const [weekTodos, milestones, counts, cards] = await Promise.all([
        todoRepo.listForWeekByUser(userId, { dueBy: end, completedSince: weekStartAt }, db),
        milestoneRepo.listDueByUser(userId, { dueBy: addDays(today, UPCOMING_MILESTONE_DAYS) }, db),
        progressRepo.countByUserSince(userId, weekStartAt, db),
        listGoalCards(userId, { lifecycle: 'active' }, db),
    ])

    return {
        weekStart: start,
        weekEnd: end,
        today,
        todos: weekTodos.filter((row) => row.todo.dueDate !== null),
        undatedTodos: weekTodos.filter((row) => row.todo.dueDate === null),
        upcomingMilestones: milestones.map((m) => ({ ...m, daysUntilDue: daysBetween(today, m.milestone.dueDate!) })),
        goals: cards.map((card) => ({
            goal: { id: card.goal.id, title: card.goal.title, type: card.goal.type },
            status: card.status,
            milestoneProgress: card.milestoneProgress,
            progressThisWeek: counts.get(card.goal.id) ?? 0,
        })),
    }
}

export async function getStatus(userId: string, goalId: string, db: Db = pg): Promise<StatusResult> {
    const goal = await requireGoal(userId, goalId, db)
    const [milestones, lastProgressAt] = await Promise.all([
        milestoneRepo.listByGoal(goal.id, db),
        progressRepo.lastOccurredAt(goal.id, db),
    ])
    return computeStatus({ goal, milestones, lastProgressAt, now: now() })
}
