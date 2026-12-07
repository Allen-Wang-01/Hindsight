// The user's active goals, one line each (id, title, type, status, open blockers), sent on every goal chat run.
import { pg } from '../../db/client.js'
import type { GoalType } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import { computeStatus, type StatusResult } from '../../domain/goalStatus.js'
import { now } from '../../lib/clock.js'
import * as blockerRepo from '../../repositories/blockerRepository.js'
import * as goalRepo from '../../repositories/goalRepository.js'
import * as milestoneRepo from '../../repositories/milestoneRepository.js'
import * as progressRepo from '../../repositories/progressEventRepository.js'
import { groupByGoal } from '../../services/dossierService.js'
import { describeReason } from '../dossierRender.js'

export const ACTIVE_GOALS_LIMIT = 20

export interface ActiveGoal {
    goalId: string
    title: string
    type: GoalType
    status: StatusResult
    openBlockers: string[]
}

export interface ActiveGoalsContext {
    goals: ActiveGoal[]
    /** All active goals, including those past the limit. */
    totalActive: number
    text: string
}

/** Newest active goals first, up to ACTIVE_GOALS_LIMIT. */
export async function loadActiveGoals(userId: string, db: Db = pg): Promise<ActiveGoalsContext> {
    const active = await goalRepo.listByUser(userId, { lifecycle: 'active' }, db)
    const listed = active.slice(0, ACTIVE_GOALS_LIMIT)
    const ids = listed.map((g) => g.id)
    const [milestones, lastProgress, blockers] = await Promise.all([
        milestoneRepo.listByGoalIds(ids, db),
        progressRepo.lastOccurredAtByGoalIds(ids, db),
        blockerRepo.listByGoalIds(ids, { status: 'open' }, db),
    ])
    const milestonesOf = groupByGoal(milestones)
    const blockersOf = groupByGoal(blockers)
    const at = now()
    const goals = listed.map(
        (goal): ActiveGoal => ({
            goalId: goal.id,
            title: goal.title,
            type: goal.type,
            status: computeStatus({
                goal,
                milestones: milestonesOf.get(goal.id) ?? [],
                lastProgressAt: lastProgress.get(goal.id) ?? null,
                now: at,
            }),
            openBlockers: (blockersOf.get(goal.id) ?? []).map((b) => b.title),
        }),
    )
    return { goals, totalActive: active.length, text: renderActiveGoals(goals, active.length, at) }
}

function formatNow(at: Date): string {
    return `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function renderActiveGoals(goals: ActiveGoal[], totalActive: number, at: Date): string {
    const lines = [`Current time: ${formatNow(at)}`, '', 'Active goals:']
    if (goals.length === 0) lines.push('  (none yet)')
    for (const g of goals) {
        const [first, ...rest] = g.status.reasons
        const reason = first ? `: ${describeReason(first)}${rest.length > 0 ? ` (+${rest.length} more)` : ''}` : ''
        const blockers =
            g.openBlockers.length > 0 ? ` · blockers: ${g.openBlockers.map((b) => `"${b}"`).join(', ')}` : ''
        lines.push(`- ${g.goalId} "${g.title}" (${g.type}) · ${g.status.status}${reason}${blockers}`)
    }
    if (totalActive > goals.length) {
        lines.push(`  ...and ${totalActive - goals.length} more active goals not listed`)
    }
    return lines.join('\n')
}
