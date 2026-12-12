// What a feed card's "Do it" may run: a short whitelist of low-impact goal writes, run together in one
// goal transaction. If the goal changed since the card was made, nothing is written and the card is stale.
import { z } from 'zod'
import type { SuggestionAction } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import { mutateGoal, type ChangeDraft, type Source } from './goalMutation.js'
import { applyAddTodo, applyMilestonePatch, applyTodoPatch } from './goalService.js'
import { applyRecordProgress } from './trackingService.js'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const text = (max: number) => z.string().trim().min(1).max(max)

/** Validates actions written by a model before they are stored on a card. */
export const suggestionActionSchema: z.ZodType<SuggestionAction> = z.discriminatedUnion('op', [
    z.object({
        op: z.literal('add_todo'),
        title: text(200),
        dueDate: date.nullable().optional(),
        milestoneId: z.string().nullable().optional(),
        milestoneTitle: z.string().nullable().optional(),
    }),
    z.object({
        op: z.literal('set_todo_due'),
        todoId: z.string(),
        todoTitle: z.string(),
        dueDate: date.nullable(),
        before: z.object({ dueDate: date.nullable() }),
    }),
    z.object({
        op: z.literal('set_milestone_due'),
        milestoneId: z.string(),
        milestoneTitle: z.string(),
        dueDate: date.nullable(),
        before: z.object({ dueDate: date.nullable() }),
    }),
    z.object({ op: z.literal('record_progress'), summary: text(500) }),
])

/** One readable line per action, for the card. */
export function describeAction(action: SuggestionAction): string {
    switch (action.op) {
        case 'add_todo': {
            const due = action.dueDate ? ` (due ${action.dueDate})` : ''
            const under = action.milestoneTitle ? ` under "${action.milestoneTitle}"` : ''
            return `Add todo "${action.title}"${due}${under}`
        }
        case 'set_todo_due':
            return `Move "${action.todoTitle}" due date: ${action.before.dueDate ?? 'none'} → ${action.dueDate ?? 'none'}`
        case 'set_milestone_due':
            return `Move milestone "${action.milestoneTitle}" due date: ${action.before.dueDate ?? 'none'} → ${action.dueDate ?? 'none'}`
        case 'record_progress':
            return `Record progress: ${action.summary}`
    }
}

export type ExecuteOutcome = { outcome: 'executed'; version: number } | { outcome: 'stale'; reason: string }

/** Thrown inside the transaction to roll back when the goal no longer matches the card. */
class StaleActionError extends Error {}

/**
 * Runs every action on the goal in one transaction. A target that is gone, a value that changed since
 * the card was made, or a goal that is no longer active makes the whole card stale.
 */
export async function executeActions(
    userId: string,
    goalId: string,
    actions: SuggestionAction[],
    source: Source,
    db: Db,
): Promise<ExecuteOutcome> {
    try {
        const { version } = await mutateGoal(userId, goalId, { source, db }, async (ctx) => {
            const { tx, goal } = ctx
            const changes: ChangeDraft[] = []
            let touched = false
            for (const action of actions) {
                if (action.op === 'add_todo') {
                    const outcome = await applyAddTodo(ctx, action)
                    changes.push(...outcome.changes)
                } else if (action.op === 'set_todo_due') {
                    const todo = await todoRepo.findById(goal.id, action.todoId, tx)
                    if (!todo || todo.status !== 'open' || todo.dueDate !== action.before.dueDate) {
                        throw new StaleActionError(`todo ${action.todoId} changed`)
                    }
                    changes.push(...(await applyTodoPatch(ctx, todo.id, { dueDate: action.dueDate })).changes)
                } else if (action.op === 'set_milestone_due') {
                    const milestone = await milestoneRepo.findById(goal.id, action.milestoneId, tx)
                    if (!milestone || milestone.status === 'done' || milestone.dueDate !== action.before.dueDate) {
                        throw new StaleActionError(`milestone ${action.milestoneId} changed`)
                    }
                    changes.push(...(await applyMilestonePatch(ctx, milestone.id, { dueDate: action.dueDate })).changes)
                } else {
                    await applyRecordProgress(ctx, { summary: action.summary }, source)
                    touched = true
                }
            }
            return { result: null, changes, touched }
        })
        return { outcome: 'executed', version }
    } catch (err) {
        if (err instanceof StaleActionError) return { outcome: 'stale', reason: err.message }
        if (err instanceof NotFoundError) return { outcome: 'stale', reason: err.message }
        if (err instanceof DomainValidationError && ['goal_not_active', 'invalid_reference'].includes(err.code)) {
            return { outcome: 'stale', reason: err.message }
        }
        throw err
    }
}
