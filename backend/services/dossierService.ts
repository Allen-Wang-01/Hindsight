// L1 goal dossier: the full current state of one goal, assembled from the domain tables.
import { pg } from '../db/client.js'
import type { Blocker, Goal, Milestone, ProgressEvent, Todo } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { computeStatus, type StatusResult } from '../domain/goalStatus.js'
import { now } from '../lib/clock.js'
import * as blockerRepo from '../repositories/blockerRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import { NotFoundError } from './errors.js'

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
            const goal = await goalRepo.findById(userId, goalId, tx)
            if (!goal) throw new NotFoundError('goal', goalId)

            const milestones = await milestoneRepo.listByGoal(goal.id, tx)
            const openTodos = await todoRepo.listByGoal(goal.id, { status: 'open' }, tx)
            const openBlockers = await blockerRepo.listByGoal(goal.id, { status: 'open' }, tx)
            const recentProgress = await progressRepo.listUnsummarized(goal.id, { limit: RECENT_PROGRESS_LIMIT }, tx)
            const lastProgressAt = await progressRepo.lastOccurredAt(goal.id, tx)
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

/** One card per goal, newest goal first. Reads each goal's dossier. */
export async function listGoalCards(
    userId: string,
    opts: { lifecycle?: Goal['lifecycle'] } = {},
    db: Db = pg,
): Promise<GoalCard[]> {
    const goals = await goalRepo.listByUser(userId, opts, db)
    const cards: GoalCard[] = []
    for (const goal of goals) {
        const dossier = await getDossier(userId, goal.id, db)
        cards.push({
            goal: dossier.goal,
            status: dossier.status,
            milestoneProgress: dossier.milestoneProgress,
            nextStep: dossier.nextStep,
            lastProgressAt: dossier.lastProgressAt,
            openBlockerCount: dossier.openBlockers.length,
        })
    }
    return cards
}

/** The dossier plus completed todos, for the goal detail page. */
export async function getGoalDetail(
    userId: string,
    goalId: string,
    db: Db = pg,
): Promise<GoalDossier & { doneTodos: Todo[] }> {
    const dossier = await getDossier(userId, goalId, db)
    const doneTodos = await todoRepo.listByGoal(dossier.goal.id, { status: 'done' }, db)
    return { ...dossier, doneTodos }
}

/** Cheap version read for working-set cache checks. */
export async function getDossierVersion(userId: string, goalId: string, db: Db = pg): Promise<number> {
    const version = await goalRepo.findVersion(userId, goalId, db)
    if (version === undefined) throw new NotFoundError('goal', goalId)
    return version
}
