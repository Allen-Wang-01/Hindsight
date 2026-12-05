// English text for goal statuses and the reasons behind them.
import type { GoalStatus, GoalType, NextStep, StatusReason, StatusResult } from '../types/api'
import { formatDate, plural } from './dates'

export const STATUS_LABELS: Record<GoalStatus, string> = {
    in_progress: 'In progress',
    stalled: 'Stalled',
    off_track: 'Off track',
    achieved: 'Achieved',
    archived: 'Archived',
}

export const TYPE_LABELS: Record<GoalType, string> = {
    learning: 'Learning',
    project: 'Project',
}

export function reasonText(reason: StatusReason): string {
    switch (reason.code) {
        case 'goal_overdue':
            return `Due ${formatDate(reason.dueDate)}, ${plural(reason.daysOverdue, 'day')} overdue`
        case 'milestone_overdue':
            return `“${reason.title}” is ${plural(reason.daysOverdue, 'day')} overdue`
        case 'idle':
            return reason.since === 'progress'
                ? `${plural(reason.idleDays, 'day')} without progress`
                : `No progress in the ${plural(reason.idleDays, 'day')} since it was created`
    }
}

export function nextStepText(step: NextStep): string | null {
    if (!step) return null
    return step.kind === 'todo' ? step.todo.title : `Milestone: ${step.milestone.title}`
}

/** The first reason, which is the one that decided the status; null when there is none. */
export function mainReason(status: StatusResult): string | null {
    const first = status.reasons[0]
    return first ? reasonText(first) : null
}
