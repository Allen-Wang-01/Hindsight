import { pg } from '../db/client.js'
import type { Goal, Milestone, Todo } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as notesRepo from '../repositories/goalNotesRepository.js'
import * as changeRepo from '../repositories/memoryChangeRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import { now } from '../lib/clock.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import { normalizeInitialNotes } from './goalNotesService.js'
import {
    changedPatch,
    diffFields,
    mutateGoal,
    sourceColumns,
    type ChangeDraft,
    type MutationContext,
    type MutationOptions,
    type MutationOutcome,
} from './goalMutation.js'
import { isPermutation, optionalText, requireDate, requireGoalType, requireTitle } from './validate.js'

// ---------- goals ----------

export interface CreateGoalInput {
    type: string
    title: string
    description?: string | null
    motivation?: string | null
    successCriteria?: string | null
    baseline?: string | null
    dueDate?: string | null
    typeData?: Record<string, unknown>
}

/** Optional initial plan for createGoal. A todo may point at one of these milestones by index. */
export interface InitialPlanInput {
    milestones?: { title: string; dueDate?: string | null }[]
    todos?: { title: string; dueDate?: string | null; milestoneIndex?: number | null }[]
    /** Initial goal notes (Markdown), saved as notes version 1. */
    notes?: string | null
}

export type GoalFieldsInput = Partial<Omit<CreateGoalInput, 'type'>>

export function normalizeGoalFields(input: GoalFieldsInput): GoalFieldsInput {
    const out: GoalFieldsInput = {}
    if (input.title !== undefined) out.title = requireTitle(input.title)
    if (input.description !== undefined) out.description = optionalText(input.description)
    if (input.motivation !== undefined) out.motivation = optionalText(input.motivation)
    if (input.successCriteria !== undefined) out.successCriteria = optionalText(input.successCriteria)
    if (input.baseline !== undefined) out.baseline = optionalText(input.baseline)
    if (input.dueDate !== undefined) out.dueDate = requireDate(input.dueDate)
    if (input.typeData !== undefined) out.typeData = input.typeData
    return out
}

/** Creates a goal, plus any initial milestones and todos, in one transaction at version 1. */
export async function createGoal(
    userId: string,
    input: CreateGoalInput & InitialPlanInput,
    opts: MutationOptions = {},
): Promise<Goal> {
    const db = opts.db ?? pg
    const type = requireGoalType(input.type)
    const fields = normalizeGoalFields(input)
    const plannedMilestones = (input.milestones ?? []).map((m) => ({
        title: requireTitle(m.title, 'milestone title'),
        dueDate: requireDate(m.dueDate ?? null),
    }))
    const plannedTodos = (input.todos ?? []).map((td) => {
        const index = td.milestoneIndex ?? null
        if (index !== null && (!Number.isInteger(index) || index < 0 || index >= plannedMilestones.length)) {
            throw new DomainValidationError('invalid_reference', `No initial milestone at index ${index}`)
        }
        return { title: requireTitle(td.title, 'todo title'), dueDate: requireDate(td.dueDate ?? null), index }
    })
    const notes = normalizeInitialNotes(input.notes)

    return db.transaction(async (tx) => {
        const at = now()
        // created_at is business time for goals; status rules count idle days from it.
        const goal = await goalRepo.insert({ ...fields, userId, type, title: fields.title!, createdAt: at }, tx)
        const changes: ChangeDraft[] = [
            { entity: 'goal', entityId: goal.id, kind: 'create', newValue: snapshotGoal(goal) },
        ]

        const milestoneIds: string[] = []
        for (const [position, m] of plannedMilestones.entries()) {
            const milestone = await milestoneRepo.insert({ goalId: goal.id, ...m, position }, tx)
            milestoneIds.push(milestone.id)
            changes.push({ entity: 'milestone', entityId: milestone.id, kind: 'create', newValue: m })
        }

        for (const [position, td] of plannedTodos.entries()) {
            const milestoneId = td.index === null ? null : milestoneIds[td.index]!
            const values = { title: td.title, dueDate: td.dueDate, milestoneId }
            const todo = await todoRepo.insert({ goalId: goal.id, ...values, position }, tx)
            changes.push({ entity: 'todo', entityId: todo.id, kind: 'create', newValue: values })
        }

        if (notes !== null) {
            await notesRepo.save({ goalId: goal.id, content: notes, version: 1, at, ...sourceColumns(opts.source) }, tx)
        }

        await changeRepo.insertMany(
            changes.map((c) => ({
                goalId: goal.id,
                userId,
                entity: c.entity,
                entityId: c.entityId,
                kind: c.kind,
                newValue: c.newValue,
                occurredAt: at,
                ...sourceColumns(opts.source),
            })),
            tx,
        )
        return goal
    })
}

function snapshotGoal(goal: Goal) {
    const { type, title, description, motivation, successCriteria, baseline, dueDate, typeData } = goal
    return { type, title, description, motivation, successCriteria, baseline, dueDate, typeData }
}

// Steps that run inside a mutateGoal callback, shared with proposalService.

/** Writes the fields of a normalized patch that differ from the goal. */
export async function applyGoalPatch(ctx: MutationContext, patch: GoalFieldsInput): Promise<MutationOutcome<Goal>> {
    const { tx, goal } = ctx
    const changes = diffFields('goal', goal.id, goal, patch)
    if (changes.length === 0) return { result: goal, changes }
    const updated = await goalRepo.update(goal.id, changedPatch(patch, changes), tx)
    return { result: updated!, changes }
}

export async function applyCompleteGoal(ctx: MutationContext): Promise<MutationOutcome<Goal>> {
    const { tx, goal, at } = ctx
    const updated = await goalRepo.update(goal.id, { lifecycle: 'completed', completedAt: at }, tx)
    const changes: ChangeDraft[] = [
        { entity: 'goal', entityId: goal.id, kind: 'update', field: 'lifecycle', oldValue: goal.lifecycle, newValue: 'completed' },
    ]
    return { result: updated!, changes }
}

export async function applyArchiveGoal(ctx: MutationContext): Promise<MutationOutcome<Goal>> {
    const { tx, goal, at } = ctx
    if (goal.lifecycle === 'archived') {
        throw new DomainValidationError('goal_already_archived', 'Goal is already archived')
    }
    const updated = await goalRepo.update(goal.id, { lifecycle: 'archived', archivedAt: at }, tx)
    const changes: ChangeDraft[] = [
        { entity: 'goal', entityId: goal.id, kind: 'archive', field: 'lifecycle', oldValue: goal.lifecycle, newValue: 'archived' },
    ]
    return { result: updated!, changes }
}

/** Updates editable fields; only changed fields are written and logged. */
export async function updateGoal(
    userId: string,
    goalId: string,
    input: GoalFieldsInput,
    opts: MutationOptions = {},
): Promise<Goal> {
    const patch = normalizeGoalFields(input)
    const { result, version } = await mutateGoal(userId, goalId, opts, (ctx) => applyGoalPatch(ctx, patch))
    return { ...result, version }
}

export async function completeGoal(userId: string, goalId: string, opts: MutationOptions = {}): Promise<Goal> {
    const { result, version } = await mutateGoal(userId, goalId, opts, applyCompleteGoal)
    return { ...result, version }
}

/** Archives an active or completed goal. */
export async function archiveGoal(userId: string, goalId: string, opts: MutationOptions = {}): Promise<Goal> {
    const { result, version } = await mutateGoal(userId, goalId, { ...opts, allowInactive: true }, applyArchiveGoal)
    return { ...result, version }
}

/** Moves a completed or archived goal back to active. */
export async function reopenGoal(userId: string, goalId: string, opts: MutationOptions = {}): Promise<Goal> {
    const { result, version } = await mutateGoal(
        userId,
        goalId,
        { ...opts, allowInactive: true },
        async ({ tx, goal }) => {
            if (goal.lifecycle === 'active') {
                throw new DomainValidationError('goal_already_active', 'Goal is already active')
            }
            const updated = await goalRepo.update(
                goal.id,
                { lifecycle: 'active', completedAt: null, archivedAt: null },
                tx,
            )
            const changes: ChangeDraft[] = [
                { entity: 'goal', entityId: goal.id, kind: 'update', field: 'lifecycle', oldValue: goal.lifecycle, newValue: 'active' },
            ]
            return { result: updated!, changes }
        },
    )
    return { ...result, version }
}

export async function getGoal(userId: string, goalId: string, db: Db = pg): Promise<Goal> {
    const goal = await goalRepo.findById(userId, goalId, db)
    if (!goal) throw new NotFoundError('goal', goalId)
    return goal
}

export async function listGoals(
    userId: string,
    opts: { lifecycle?: Goal['lifecycle'] } = {},
    db: Db = pg,
): Promise<Goal[]> {
    return goalRepo.listByUser(userId, opts, db)
}

// ---------- milestones ----------

export interface MilestoneInput {
    title?: string
    dueDate?: string | null
}

export async function addMilestone(
    userId: string,
    goalId: string,
    input: { title: string; dueDate?: string | null },
    opts: MutationOptions = {},
): Promise<Milestone> {
    const title = requireTitle(input.title)
    const dueDate = requireDate(input.dueDate ?? null)
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal }) => {
        const position = await milestoneRepo.nextPosition(goal.id, tx)
        const milestone = await milestoneRepo.insert({ goalId: goal.id, title, dueDate, position }, tx)
        return {
            result: milestone,
            changes: [{ entity: 'milestone', entityId: milestone.id, kind: 'create', newValue: { title, dueDate } }],
        }
    })
    return result
}

export function normalizeMilestoneFields(input: MilestoneInput): Partial<Milestone> {
    const patch: Partial<Milestone> = {}
    if (input.title !== undefined) patch.title = requireTitle(input.title)
    if (input.dueDate !== undefined) patch.dueDate = requireDate(input.dueDate)
    return patch
}

/** Writes the fields of a normalized milestone patch that differ. Runs inside a mutateGoal callback. */
export async function applyMilestonePatch(
    ctx: MutationContext,
    milestoneId: string,
    patch: Partial<Milestone>,
): Promise<MutationOutcome<Milestone>> {
    const { tx, goal } = ctx
    const milestone = await milestoneRepo.findById(goal.id, milestoneId, tx)
    if (!milestone) throw new NotFoundError('milestone', milestoneId)
    const changes = diffFields('milestone', milestone.id, milestone, patch)
    if (changes.length === 0) return { result: milestone, changes }
    const updated = await milestoneRepo.update(goal.id, milestone.id, changedPatch(patch, changes), tx)
    return { result: updated!, changes }
}

export async function updateMilestone(
    userId: string,
    goalId: string,
    milestoneId: string,
    input: MilestoneInput,
    opts: MutationOptions = {},
): Promise<Milestone> {
    const patch = normalizeMilestoneFields(input)
    const { result } = await mutateGoal(userId, goalId, opts, (ctx) => applyMilestonePatch(ctx, milestoneId, patch))
    return result
}

/**
 * Marks a milestone done and logs a milestone_done progress event (no memory change,
 * so activity shows it once). No-op if already done.
 */
export async function completeMilestone(
    userId: string,
    goalId: string,
    milestoneId: string,
    opts: MutationOptions = {},
): Promise<Milestone> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal, at }) => {
        const milestone = await milestoneRepo.findById(goal.id, milestoneId, tx)
        if (!milestone) throw new NotFoundError('milestone', milestoneId)
        if (milestone.status === 'done') return { result: milestone, changes: [] }

        const updated = await milestoneRepo.update(goal.id, milestone.id, { status: 'done', completedAt: at }, tx)
        await progressRepo.insert(
            {
                goalId: goal.id,
                userId,
                kind: 'milestone_done',
                summary: `Completed milestone: ${milestone.title}`,
                milestoneId: milestone.id,
                occurredAt: at,
                ...sourceColumns(opts.source),
            },
            tx,
        )
        return { result: updated!, changes: [], touched: true }
    })
    return result
}

export async function reorderMilestones(
    userId: string,
    goalId: string,
    orderedIds: string[],
    opts: MutationOptions = {},
): Promise<Milestone[]> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal }) => {
        const current = await milestoneRepo.listByGoal(goal.id, tx)
        const currentIds = current.map((m) => m.id)
        if (!isPermutation(orderedIds, currentIds)) {
            throw new DomainValidationError('invalid_order', 'Order must list every milestone of the goal exactly once')
        }
        if (orderedIds.every((id, i) => id === currentIds[i])) return { result: current, changes: [] }
        await milestoneRepo.setPositions(goal.id, orderedIds, tx)
        return {
            result: await milestoneRepo.listByGoal(goal.id, tx),
            changes: [
                { entity: 'goal', entityId: goal.id, kind: 'update', field: 'milestoneOrder', oldValue: currentIds, newValue: orderedIds },
            ],
        }
    })
    return result
}

// ---------- todos ----------

export interface TodoInput {
    title?: string
    dueDate?: string | null
    milestoneId?: string | null
}

async function requireMilestoneOfGoal(goalId: string, milestoneId: string | null | undefined, tx: Db) {
    if (milestoneId === undefined || milestoneId === null) return
    const milestone = await milestoneRepo.findById(goalId, milestoneId, tx)
    if (!milestone) throw new NotFoundError('milestone', milestoneId)
}

export async function addTodo(
    userId: string,
    goalId: string,
    input: { title: string; dueDate?: string | null; milestoneId?: string | null },
    opts: MutationOptions = {},
): Promise<Todo> {
    const { result } = await mutateGoal(userId, goalId, opts, (ctx) => applyAddTodo(ctx, input))
    return result
}

/** Adds a todo at the end of the list. Runs inside a mutateGoal callback. */
export async function applyAddTodo(
    ctx: MutationContext,
    input: { title: string; dueDate?: string | null; milestoneId?: string | null },
): Promise<MutationOutcome<Todo>> {
    const { tx, goal } = ctx
    const title = requireTitle(input.title)
    const dueDate = requireDate(input.dueDate ?? null)
    const milestoneId = input.milestoneId ?? null
    await requireMilestoneOfGoal(goal.id, milestoneId, tx)
    const position = await todoRepo.nextPosition(goal.id, tx)
    const todo = await todoRepo.insert({ goalId: goal.id, title, dueDate, milestoneId, position }, tx)
    return {
        result: todo,
        changes: [{ entity: 'todo', entityId: todo.id, kind: 'create', newValue: { title, dueDate, milestoneId } }],
    }
}

export async function updateTodo(
    userId: string,
    goalId: string,
    todoId: string,
    input: TodoInput,
    opts: MutationOptions = {},
): Promise<Todo> {
    const patch: Partial<Todo> = {}
    if (input.title !== undefined) patch.title = requireTitle(input.title)
    if (input.dueDate !== undefined) patch.dueDate = requireDate(input.dueDate)
    if (input.milestoneId !== undefined) patch.milestoneId = input.milestoneId
    const { result } = await mutateGoal(userId, goalId, opts, (ctx) => applyTodoPatch(ctx, todoId, patch))
    return result
}

/** Writes the fields of a normalized todo patch that differ. Runs inside a mutateGoal callback. */
export async function applyTodoPatch(
    ctx: MutationContext,
    todoId: string,
    patch: Partial<Todo>,
): Promise<MutationOutcome<Todo>> {
    const { tx, goal } = ctx
    const todo = await todoRepo.findById(goal.id, todoId, tx)
    if (!todo) throw new NotFoundError('todo', todoId)
    await requireMilestoneOfGoal(goal.id, patch.milestoneId, tx)
    const changes = diffFields('todo', todo.id, todo, patch)
    if (changes.length === 0) return { result: todo, changes }
    const updated = await todoRepo.update(goal.id, todo.id, changedPatch(patch, changes), tx)
    return { result: updated!, changes }
}

/** Drops an open todo. No-op if already dropped. */
export async function dropTodo(
    userId: string,
    goalId: string,
    todoId: string,
    opts: MutationOptions = {},
): Promise<Todo> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal }) => {
        const todo = await todoRepo.findById(goal.id, todoId, tx)
        if (!todo) throw new NotFoundError('todo', todoId)
        if (todo.status === 'dropped') return { result: todo, changes: [] }
        if (todo.status !== 'open') throw new DomainValidationError('todo_not_open', 'Only open todos can be dropped')
        const updated = await todoRepo.update(goal.id, todo.id, { status: 'dropped' }, tx)
        return {
            result: updated!,
            changes: [{ entity: 'todo', entityId: todo.id, kind: 'update', field: 'status', oldValue: 'open', newValue: 'dropped' }],
        }
    })
    return result
}

export async function reorderTodos(
    userId: string,
    goalId: string,
    orderedIds: string[],
    opts: MutationOptions = {},
): Promise<Todo[]> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, goal }) => {
        const current = await todoRepo.listByGoal(goal.id, {}, tx)
        const currentIds = current.map((t) => t.id)
        if (!isPermutation(orderedIds, currentIds)) {
            throw new DomainValidationError('invalid_order', 'Order must list every todo of the goal exactly once')
        }
        if (orderedIds.every((id, i) => id === currentIds[i])) return { result: current, changes: [] }
        await todoRepo.setPositions(goal.id, orderedIds, tx)
        return {
            result: await todoRepo.listByGoal(goal.id, {}, tx),
            changes: [
                { entity: 'goal', entityId: goal.id, kind: 'update', field: 'todoOrder', oldValue: currentIds, newValue: orderedIds },
            ],
        }
    })
    return result
}
