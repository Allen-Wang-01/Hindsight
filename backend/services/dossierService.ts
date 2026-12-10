// L1 goal dossier: the full current state of one goal, assembled from the domain tables.
import { pg } from '../db/client.js'
import type { Blocker, Goal, Milestone, ProgressEvent, Todo } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { computeStatus, type StatusResult } from '../domain/goalStatus.js'
import { now } from '../lib/clock.js'
import * as blockerRepo from '../repositories/blockerRepository.js'
import * as notesRepo from '../repositories/goalNotesRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import { NotFoundError } from './errors.js'
import { notesView, type NotesView } from './goalNotesService.js'

export const RECENT_PROGRESS_LIMIT = 10

export type NextStep = { kind: 'todo'; todo: Todo } | { kind: 'milestone'; milestone: Milestone } | null

export interface GoalDossier {
    goal: Goal
    version: number
    status: StatusResult
    milestones: Milestone[]
    milestoneProgress: { done: number; total: number }
    openTodos: Todo[]
    openBlockers: Blocker[]
    notes: NotesView
    /** Not yet folded into goal.progressSummary, newest first, up to RECENT_PROGRESS_LIMIT. */
    recentProgress: ProgressEvent[]
    /** Latest progress of any kind, summarized or not. */
    lastProgressAt: Date | null
    nextStep: NextStep
}

/** First open todo by position; otherwise the first pending milestone. */
export function pickNextStep(openTodos: Todo[], milestones: Milestone[]): NextStep {
    const todo = openTodos[0]
    if (todo) return { kind: 'todo', todo }
    const milestone = milestones.find((m) => m.status !== 'done')
    return milestone ? { kind: 'milestone', milestone } : null
}

/** Reads one consistent snapshot so the version always matches the content. */
export async function getDossier(userId: string, goalId: string, db: Db = pg): Promise<GoalDossier> {
    return db.transaction(
        async (tx) => {
            // Sent together; child rows are discarded unless the goal belongs to the user.
            const [goal, milestones, openTodos, openBlockers, recentProgress, lastProgressAt, notes] = await Promise.all([
                goalRepo.findById(userId, goalId, tx),
                milestoneRepo.listByGoal(goalId, tx),
                todoRepo.listByGoal(goalId, { status: 'open' }, tx),
                blockerRepo.listByGoal(goalId, { status: 'open' }, tx),
                progressRepo.listUnsummarized(goalId, { limit: RECENT_PROGRESS_LIMIT }, tx),
                progressRepo.lastOccurredAt(goalId, tx),
                notesRepo.findByGoal(goalId, tx),
            ])
            if (!goal) throw new NotFoundError('goal', goalId)
            return {
                goal,
                version: goal.version,
                status: computeStatus({ goal, milestones, lastProgressAt, now: now() }),
                milestones,
                milestoneProgress: {
                    done: milestones.filter((m) => m.status === 'done').length,
                    total: milestones.length,
                },
                openTodos,
                openBlockers,
                notes: notesView(notes),
                recentProgress,
                lastProgressAt,
                nextStep: pickNextStep(openTodos, milestones),
            }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
    )
}

/** What a goal card on the Goals page shows. */
export interface GoalCard {
    goal: Goal
    status: StatusResult
    milestoneProgress: { done: number; total: number }
    nextStep: NextStep
    lastProgressAt: Date | null
    openBlockerCount: number
}

/** One card per goal, newest goal first. Child rows for all goals come from one query per table. */
export async function listGoalCards(
    userId: string,
    opts: { lifecycle?: Goal['lifecycle'] } = {},
    db: Db = pg,
): Promise<GoalCard[]> {
    const goals = await goalRepo.listByUser(userId, opts, db)
    const ids = goals.map((g) => g.id)
    const [milestones, openTodos, openBlockers, lastProgress] = await Promise.all([
        milestoneRepo.listByGoalIds(ids, db),
        todoRepo.listByGoalIds(ids, { status: 'open' }, db),
        blockerRepo.listByGoalIds(ids, { status: 'open' }, db),
        progressRepo.lastOccurredAtByGoalIds(ids, db),
    ])
    const milestonesOf = groupByGoal(milestones)
    const todosOf = groupByGoal(openTodos)
    const blockersOf = groupByGoal(openBlockers)
    const at = now()

    return goals.map((goal) => {
        const goalMilestones = milestonesOf.get(goal.id) ?? []
        const lastProgressAt = lastProgress.get(goal.id) ?? null
        return {
            goal,
            status: computeStatus({ goal, milestones: goalMilestones, lastProgressAt, now: at }),
            milestoneProgress: {
                done: goalMilestones.filter((m) => m.status === 'done').length,
                total: goalMilestones.length,
            },
            nextStep: pickNextStep(todosOf.get(goal.id) ?? [], goalMilestones),
            lastProgressAt,
            openBlockerCount: blockersOf.get(goal.id)?.length ?? 0,
        }
    })
}

/** Rows grouped by goal id, keeping their order. */
export function groupByGoal<T extends { goalId: string }>(rows: T[]): Map<string, T[]> {
    const groups = new Map<string, T[]>()
    for (const row of rows) {
        const list = groups.get(row.goalId)
        if (list) list.push(row)
        else groups.set(row.goalId, [row])
    }
    return groups
}

export interface GoalDetail extends GoalDossier {
    doneTodos: Todo[]
    /** Titles of conversations the detail refers to (the notes' source); a missing id means it was deleted. */
    sessionTitles: Record<string, string | null>
}

/** The dossier plus completed todos and source conversation titles, for the goal detail page. */
export async function getGoalDetail(userId: string, goalId: string, db: Db = pg): Promise<GoalDetail> {
    const dossier = await getDossier(userId, goalId, db)
    const sourceIds = dossier.notes.sourceSessionId ? [dossier.notes.sourceSessionId] : []
    const [doneTodos, titles] = await Promise.all([
        todoRepo.listByGoal(dossier.goal.id, { status: 'done' }, db),
        sessionRepo.listTitles(userId, sourceIds, db),
    ])
    return { ...dossier, doneTodos, sessionTitles: Object.fromEntries(titles) }
}

/** Cheap version read for working-set cache checks. */
export async function getDossierVersion(userId: string, goalId: string, db: Db = pg): Promise<number> {
    const version = await goalRepo.findVersion(userId, goalId, db)
    if (version === undefined) throw new NotFoundError('goal', goalId)
    return version
}
