// Goal tool handlers: validate arguments with zod, call the goal services, map errors to ToolErrors.
import { z } from 'zod'
import { pg } from '../../db/client.js'
import type { Blocker, Goal, GoalProposal, Milestone, ProgressEvent, Todo } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import type { EmbedTexts } from '../../lib/embedTexts.js'
import { toUtcDateString } from '../../domain/dates.js'
import { now } from '../../lib/clock.js'
import { getDossier } from '../../services/dossierService.js'
import { DomainValidationError, NotFoundError } from '../../services/errors.js'
import type { MutationOptions } from '../../services/goalMutation.js'
import * as goals from '../../services/goalService.js'
import * as proposals from '../../services/proposalService.js'
import * as tracking from '../../services/trackingService.js'
import { requireDate } from '../../services/validate.js'
import { createLogger } from '../../utils/logger.js'
import { renderDossier } from '../dossierRender.js'
import { describeProposal } from '../proposalRender.js'
import { searchHistory } from './historySearch.js'
import { toolError } from './types.js'
import type { ToolContext, ToolHandler, ToolOutcome } from './types.js'

const log = createLogger('goal-tools')

interface Actor {
    userId: string
    /** Passed to every service write: source fields plus the database. */
    opts: MutationOptions & { db: Db }
}

function describeIssues(error: z.ZodError): string {
    return error.issues
        .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
        .join('; ')
}

/** Wraps one tool: user check, argument validation, error mapping. */
function goalTool<S extends z.ZodType>(
    name: string,
    schema: S,
    db: Db,
    run: (args: z.infer<S>, actor: Actor) => Promise<ToolOutcome>,
): ToolHandler {
    return async (rawArgs: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> => {
        if (!ctx.userId) {
            return { result: toolError('internal', `${name} has no user to act for`) }
        }

        const parsed = schema.safeParse(rawArgs)
        if (!parsed.success) {
            return { result: toolError('invalid_argument', describeIssues(parsed.error)) }
        }

        const source = {
            runId: ctx.runId,
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        }
        try {
            return await run(parsed.data, { userId: ctx.userId, opts: { source, db } })
        } catch (err) {
            if (err instanceof NotFoundError) {
                return { result: toolError('not_found', err.message) }
            }
            if (err instanceof DomainValidationError) {
                return { result: toolError('invalid_argument', err.message, err.code) }
            }
            log.error('goal_tool_failed', {
                tool: name,
                error: err instanceof Error ? err.message : String(err),
            })
            return { result: toolError('internal', `${name} failed while running`) }
        }
    }
}

// ---------- result views (what the model sees) ----------

function goalView(g: Goal) {
    return {
        goal_id: g.id,
        type: g.type,
        title: g.title,
        description: g.description,
        motivation: g.motivation,
        success_criteria: g.successCriteria,
        baseline: g.baseline,
        due_date: g.dueDate,
        lifecycle: g.lifecycle,
    }
}

function milestoneView(m: Milestone) {
    return { milestone_id: m.id, title: m.title, due_date: m.dueDate, status: m.status }
}

function todoView(td: Todo) {
    return { todo_id: td.id, title: td.title, due_date: td.dueDate, milestone_id: td.milestoneId, status: td.status }
}

function blockerView(b: Blocker) {
    return {
        blocker_id: b.id,
        title: b.title,
        description: b.description,
        status: b.status,
        occurrence_count: b.occurrenceCount,
    }
}

function progressView(e: ProgressEvent) {
    return { event_id: e.id, summary: e.summary, occurred_at: e.occurredAt.toISOString() }
}

// ---------- argument helpers ----------

const id = z.string().min(1)
const optionalText = z.string().nullable().optional()
const optionalDate = z.string().nullable().optional()

/** Only the keys the model actually passed, renamed to the service's field names. */
function pick<T extends Record<string, unknown>>(args: T, names: Record<string, string>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [from, to] of Object.entries(names)) {
        if (args[from] !== undefined) out[to] = args[from]
    }
    return out
}

const GOAL_FIELDS = {
    title: 'title',
    description: 'description',
    motivation: 'motivation',
    success_criteria: 'successCriteria',
    baseline: 'baseline',
    due_date: 'dueDate',
}

/** A bare date means midday UTC that day; today's is capped at the current time. Future dates pass through to be rejected. */
function parseOccurredAt(value: string): Date {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        requireDate(value)
        const midday = new Date(`${value}T12:00:00Z`)
        const current = now()
        return value === toUtcDateString(current) && midday > current ? current : midday
    }
    const parsed = Date.parse(value)
    if (Number.isNaN(parsed)) throw new DomainValidationError('invalid_date', `Invalid timestamp: ${value}`)
    return new Date(parsed)
}

async function readDossier(userId: string, goalId: string, db: Db): Promise<ToolOutcome> {
    const dossier = await getDossier(userId, goalId, db)
    const rendered = renderDossier(dossier)
    return {
        result: { goal_id: goalId, version: dossier.version, dossier: rendered },
        goal: { goalId, version: dossier.version, rendered },
    }
}

/** Write results carry the goal id so the conversation service knows what changed. */
function written(goalId: string, result: Record<string, unknown>): ToolOutcome {
    return { result: { goal_id: goalId, ...result }, goal: { goalId } }
}

const PENDING_NOTE =
    'Not applied yet. The user sees a confirmation card for it. Tell them what is waiting for confirmation ' +
    'and end your reply; it takes effect only when they confirm.'

/**
 * A write that may include a proposal. `direct` holds what was applied right away;
 * the proposal, if any, is reported as pending and its id goes to the system.
 */
function withProposal(goalId: string, direct: Record<string, unknown>, proposal: GoalProposal | null): ToolOutcome {
    const result: Record<string, unknown> = { goal_id: goalId, ...direct }
    if (proposal) {
        result.pending_confirmation = {
            proposal_id: proposal.id,
            changes: describeProposal(proposal),
            note: PENDING_NOTE,
        }
    } else if (Object.keys(direct).length === 0) {
        result.note = 'Nothing changed: the goal already has these values.'
    }
    return { result, goal: proposal ? { goalId, proposalId: proposal.id } : { goalId } }
}

/** Splits picked fields into those applied directly and those that need confirmation. */
function split(fields: Record<string, unknown>, gated: readonly string[]) {
    const direct: Record<string, unknown> = {}
    const confirm: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(fields)) (gated.includes(key) ? confirm : direct)[key] = value
    return { direct, confirm }
}

/** Goal fields that change the commitment and wait for confirmation. */
const GATED_GOAL_FIELDS = ['title', 'successCriteria', 'dueDate'] as const
const correctionArg = z.boolean().optional()

// ---------- handlers ----------

export interface GoalHandlerDeps {
    /** Query embedding for search_history; tests pass a fake. */
    embed?: EmbedTexts
}

export function createGoalHandlers(db: Db = pg, deps: GoalHandlerDeps = {}): Record<string, ToolHandler> {
    return {
        get_goal_dossier: goalTool('get_goal_dossier', z.object({ goal_id: id }), db, (a, { userId }) =>
            readDossier(userId, a.goal_id, db),
        ),

        create_goal: goalTool(
            'create_goal',
            z.object({
                type: z.string(),
                title: z.string(),
                description: optionalText,
                motivation: optionalText,
                success_criteria: optionalText,
                baseline: optionalText,
                due_date: optionalDate,
                milestones: z.array(z.object({ title: z.string(), due_date: optionalDate })).optional(),
                todos: z
                    .array(
                        z.object({
                            title: z.string(),
                            due_date: optionalDate,
                            milestone_index: z.number().int().nullable().optional(),
                        }),
                    )
                    .optional(),
            }),
            db,
            async (a, { userId, opts }) => {
                const goal = await goals.createGoal(
                    userId,
                    {
                        type: a.type,
                        title: a.title,
                        ...pick(a, GOAL_FIELDS),
                        milestones: (a.milestones ?? []).map((m) => ({ title: m.title, dueDate: m.due_date ?? null })),
                        todos: (a.todos ?? []).map((td) => ({
                            title: td.title,
                            dueDate: td.due_date ?? null,
                            milestoneIndex: td.milestone_index ?? null,
                        })),
                    },
                    opts,
                )
                // The dossier gives the model every new id in one consistent format.
                return readDossier(userId, goal.id, db)
            },
        ),

        update_goal: goalTool(
            'update_goal',
            z.object({
                goal_id: id,
                title: z.string().optional(),
                description: optionalText,
                motivation: optionalText,
                success_criteria: optionalText,
                baseline: optionalText,
                due_date: optionalDate,
                correction: correctionArg,
            }),
            db,
            async (a, { userId, opts }) => {
                const fields = pick(a, GOAL_FIELDS)
                if (Object.keys(fields).length === 0) {
                    return { result: toolError('invalid_argument', 'pass at least one field to change') }
                }
                // Validate everything before writing anything.
                goals.normalizeGoalFields(fields)
                const { direct, confirm } = split(fields, GATED_GOAL_FIELDS)
                const proposal =
                    Object.keys(confirm).length > 0
                        ? await proposals.propose(
                              userId,
                              a.goal_id,
                              [{ op: 'update_goal', fields: confirm, correction: a.correction ?? false }],
                              opts,
                          )
                        : null
                let applied = {}
                if (Object.keys(direct).length > 0) {
                    const goal = await goals.updateGoal(userId, a.goal_id, direct, {
                        ...opts,
                        correction: a.correction ?? false,
                    })
                    applied = { goal: goalView(goal) }
                }
                return withProposal(a.goal_id, applied, proposal)
            },
        ),

        set_goal_lifecycle: goalTool(
            'set_goal_lifecycle',
            z.object({ goal_id: id, action: z.enum(['complete', 'archive', 'reopen']) }),
            db,
            async (a, { userId, opts }) => {
                if (a.action === 'reopen') {
                    const goal = await goals.reopenGoal(userId, a.goal_id, opts)
                    return written(goal.id, { goal: goalView(goal) })
                }
                const op = a.action === 'complete' ? 'complete_goal' : 'archive_goal'
                const proposal = await proposals.propose(userId, a.goal_id, [{ op }], opts)
                return withProposal(a.goal_id, {}, proposal)
            },
        ),

        add_milestone: goalTool(
            'add_milestone',
            z.object({ goal_id: id, title: z.string(), due_date: optionalDate }),
            db,
            async (a, { userId, opts }) => {
                const milestone = await goals.addMilestone(
                    userId,
                    a.goal_id,
                    { title: a.title, dueDate: a.due_date ?? null },
                    opts,
                )
                return written(a.goal_id, { milestone: milestoneView(milestone) })
            },
        ),

        update_milestone: goalTool(
            'update_milestone',
            z.object({
                goal_id: id,
                milestone_id: id,
                title: z.string().optional(),
                due_date: optionalDate,
                correction: correctionArg,
            }),
            db,
            async (a, { userId, opts }) => {
                const fields = pick(a, { title: 'title', due_date: 'dueDate' })
                if (Object.keys(fields).length === 0) {
                    return { result: toolError('invalid_argument', 'pass at least one field to change') }
                }
                goals.normalizeMilestoneFields(fields)
                const correction = a.correction ?? false
                const proposal =
                    a.due_date !== undefined
                        ? await proposals.propose(
                              userId,
                              a.goal_id,
                              [{ op: 'update_milestone', milestoneId: a.milestone_id, dueDate: a.due_date, correction }],
                              opts,
                          )
                        : null
                let applied = {}
                if (a.title !== undefined) {
                    const milestone = await goals.updateMilestone(
                        userId,
                        a.goal_id,
                        a.milestone_id,
                        { title: a.title },
                        { ...opts, correction },
                    )
                    applied = { milestone: milestoneView(milestone) }
                }
                return withProposal(a.goal_id, applied, proposal)
            },
        ),

        complete_milestone: goalTool(
            'complete_milestone',
            z.object({ goal_id: id, milestone_id: id }),
            db,
            async (a, { userId, opts }) => {
                const milestone = await goals.completeMilestone(userId, a.goal_id, a.milestone_id, opts)
                return written(a.goal_id, { milestone: milestoneView(milestone) })
            },
        ),

        add_todo: goalTool(
            'add_todo',
            z.object({ goal_id: id, title: z.string(), due_date: optionalDate, milestone_id: id.nullable().optional() }),
            db,
            async (a, { userId, opts }) => {
                const todo = await goals.addTodo(
                    userId,
                    a.goal_id,
                    { title: a.title, dueDate: a.due_date ?? null, milestoneId: a.milestone_id ?? null },
                    opts,
                )
                return written(a.goal_id, { todo: todoView(todo) })
            },
        ),

        update_todo: goalTool(
            'update_todo',
            z.object({
                goal_id: id,
                todo_id: id,
                title: z.string().optional(),
                due_date: optionalDate,
                milestone_id: id.nullable().optional(),
                correction: correctionArg,
            }),
            db,
            async (a, { userId, opts }) => {
                const fields = pick(a, { title: 'title', due_date: 'dueDate', milestone_id: 'milestoneId' })
                if (Object.keys(fields).length === 0) {
                    return { result: toolError('invalid_argument', 'pass at least one field to change') }
                }
                const todo = await goals.updateTodo(userId, a.goal_id, a.todo_id, fields, {
                    ...opts,
                    correction: a.correction ?? false,
                })
                return written(a.goal_id, { todo: todoView(todo) })
            },
        ),

        set_todo_status: goalTool(
            'set_todo_status',
            z.object({ goal_id: id, todo_id: id, status: z.enum(['done', 'open', 'dropped']) }),
            db,
            async (a, { userId, opts }) => {
                const action = { done: tracking.completeTodo, open: tracking.reopenTodo, dropped: goals.dropTodo }
                const todo = await action[a.status](userId, a.goal_id, a.todo_id, opts)
                return written(a.goal_id, { todo: todoView(todo) })
            },
        ),

        record_progress: goalTool(
            'record_progress',
            z.object({ goal_id: id, summary: z.string(), occurred_at: z.string().optional() }),
            db,
            async (a, { userId, opts }) => {
                const event = await tracking.recordProgress(
                    userId,
                    a.goal_id,
                    {
                        summary: a.summary,
                        ...(a.occurred_at !== undefined ? { occurredAt: parseOccurredAt(a.occurred_at) } : {}),
                    },
                    opts,
                )
                return written(a.goal_id, { progress: progressView(event) })
            },
        ),

        correct_progress: goalTool(
            'correct_progress',
            z.object({
                goal_id: id,
                progress_event_id: id,
                summary: z.string().optional(),
                occurred_at: z.string().optional(),
            }),
            db,
            async (a, { userId, opts }) => {
                if (a.summary === undefined && a.occurred_at === undefined) {
                    return { result: toolError('invalid_argument', 'pass summary or occurred_at to correct') }
                }
                const event = await tracking.correctProgress(
                    userId,
                    a.goal_id,
                    a.progress_event_id,
                    {
                        ...(a.summary !== undefined ? { summary: a.summary } : {}),
                        ...(a.occurred_at !== undefined ? { occurredAt: parseOccurredAt(a.occurred_at) } : {}),
                    },
                    opts,
                )
                return written(a.goal_id, { progress: progressView(event) })
            },
        ),

        resolve_proposal: goalTool(
            'resolve_proposal',
            z.object({ proposal_id: id, decision: z.enum(['confirm', 'reject']) }),
            db,
            async (a, { userId, opts }) => {
                const resolveOpts = {
                    via: 'chat' as const,
                    db,
                    ...(opts.source?.runId ? { runId: opts.source.runId } : {}),
                }
                if (a.decision === 'reject') {
                    const proposal = await proposals.reject(userId, a.proposal_id, resolveOpts)
                    return {
                        result: { proposal_id: proposal.id, goal_id: proposal.goalId, outcome: 'rejected' },
                        goal: { goalId: proposal.goalId, proposalId: proposal.id },
                    }
                }
                const { proposal, outcome } = await proposals.apply(userId, a.proposal_id, resolveOpts)
                const result: Record<string, unknown> = {
                    proposal_id: proposal.id,
                    goal_id: proposal.goalId,
                    outcome,
                    changes: describeProposal(proposal),
                }
                if (outcome === 'stale') {
                    result.note =
                        'Nothing was applied: the goal changed after this was proposed. ' +
                        'Read the dossier and propose again if the user still wants it.'
                }
                return { result, goal: { goalId: proposal.goalId, proposalId: proposal.id } }
            },
        ),

        report_blocker: goalTool(
            'report_blocker',
            z.object({
                goal_id: id,
                blocker_id: id.optional(),
                title: z.string().optional(),
                description: z.string().optional(),
            }),
            db,
            async (a, { userId, opts }) => {
                if ((a.blocker_id === undefined) === (a.title === undefined)) {
                    return {
                        result: toolError(
                            'invalid_argument',
                            'pass blocker_id to count an existing blocker, or title for a new one, not both',
                        ),
                    }
                }
                const input =
                    a.blocker_id !== undefined
                        ? { blockerId: a.blocker_id }
                        : { title: a.title!, description: a.description ?? null }
                const blocker = await tracking.reportBlocker(userId, a.goal_id, input, opts)
                return written(a.goal_id, { blocker: blockerView(blocker) })
            },
        ),

        resolve_blocker: goalTool(
            'resolve_blocker',
            z.object({ goal_id: id, blocker_id: id }),
            db,
            async (a, { userId, opts }) => {
                const blocker = await tracking.resolveBlocker(userId, a.goal_id, a.blocker_id, opts)
                return written(a.goal_id, { blocker: blockerView(blocker) })
            },
        ),

        search_history: goalTool(
            'search_history',
            z.object({ query: z.string().trim().min(1), goal_id: id.optional() }),
            db,
            (a, { userId, opts }) =>
                searchHistory(userId, a, { db, sessionId: opts.source?.sessionId, embed: deps.embed }),
        ),
    }
}

export const GOAL_HANDLERS: Record<string, ToolHandler> = createGoalHandlers()
