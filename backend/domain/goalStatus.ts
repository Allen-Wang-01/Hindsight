import type { Goal, GoalType, Milestone } from '../db/schema/index.js'
import { daysBetween, toUtcDateString } from './dates.js'

export const STALL_DAYS: Record<GoalType, number> = { learning: 7, project: 10 }

export type GoalStatus = 'achieved' | 'archived' | 'off_track' | 'stalled' | 'in_progress'

export type StatusReason =
    | { code: 'goal_overdue'; dueDate: string; daysOverdue: number }
    | { code: 'milestone_overdue'; milestoneId: string; title: string; dueDate: string; daysOverdue: number }
    | { code: 'idle'; idleDays: number; threshold: number; since: 'progress' | 'created' }

export interface StatusInput {
    goal: Pick<Goal, 'type' | 'lifecycle' | 'dueDate' | 'createdAt'>
    milestones: Pick<Milestone, 'id' | 'title' | 'dueDate' | 'status'>[]
    lastProgressAt: Date | null
    now: Date
}

export interface StatusResult {
    status: GoalStatus
    reasons: StatusReason[]
}

/** Computes goal health from deterministic rules. Priority: off_track > stalled > in_progress. */
export function computeStatus({ goal, milestones, lastProgressAt, now }: StatusInput): StatusResult {
    if (goal.lifecycle === 'completed') return { status: 'achieved', reasons: [] }
    if (goal.lifecycle === 'archived') return { status: 'archived', reasons: [] }

    const today = toUtcDateString(now)
    const reasons: StatusReason[] = []

    if (goal.dueDate && goal.dueDate < today) {
        reasons.push({ code: 'goal_overdue', dueDate: goal.dueDate, daysOverdue: daysBetween(goal.dueDate, today) })
    }

    const overdueMilestones = milestones
        .filter((m) => m.status !== 'done' && m.dueDate !== null && m.dueDate < today)
        .map((m) => ({
            code: 'milestone_overdue' as const,
            milestoneId: m.id,
            title: m.title,
            dueDate: m.dueDate as string,
            daysOverdue: daysBetween(m.dueDate as string, today),
        }))
        .sort((a, b) => b.daysOverdue - a.daysOverdue)
    reasons.push(...overdueMilestones)

    const useProgress = lastProgressAt !== null && lastProgressAt > goal.createdAt
    const since = useProgress ? lastProgressAt : goal.createdAt
    const idleDays = daysBetween(toUtcDateString(since), today)
    const threshold = STALL_DAYS[goal.type]
    if (idleDays >= threshold) {
        reasons.push({ code: 'idle', idleDays, threshold, since: useProgress ? 'progress' : 'created' })
    }

    const offTrack = reasons.some((r) => r.code === 'goal_overdue' || r.code === 'milestone_overdue')
    const status: GoalStatus = offTrack ? 'off_track' : reasons.length > 0 ? 'stalled' : 'in_progress'
    return { status, reasons }
}
