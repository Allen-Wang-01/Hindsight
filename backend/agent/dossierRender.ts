// Renders a GoalDossier as compact text for the model. Every entity carries its id for later tool calls.
import { toUtcDateString } from '../domain/dates.js'
import type { StatusReason } from '../domain/goalStatus.js'
import type { GoalDossier } from '../services/dossierService.js'

function day(d: Date): string {
    return toUtcDateString(d)
}

/** Caps that keep a dossier's size bounded however long the goal runs. */
export const DOSSIER_OPEN_TODOS_LIMIT = 25
export const DOSSIER_OPEN_BLOCKERS_LIMIT = 10
export const DOSSIER_DONE_MILESTONES_LIMIT = 5

/** Marks where the notes text starts and ends; not part of the notes. */
const NOTES_FENCE = '~~~~~'

function plural(n: number, word: string): string {
    return `${n} ${word}${n === 1 ? '' : 's'}`
}

export function describeReason(reason: StatusReason): string {
    switch (reason.code) {
        case 'goal_overdue':
            return `goal is ${plural(reason.daysOverdue, 'day')} past its due date ${reason.dueDate}`
        case 'milestone_overdue':
            return `milestone ${reason.milestoneId} "${reason.title}" is ${plural(reason.daysOverdue, 'day')} past due (${reason.dueDate})`
        case 'idle':
            return reason.since === 'progress'
                ? `no progress for ${plural(reason.idleDays, 'day')} (stall threshold ${reason.threshold})`
                : `no progress since the goal was created ${plural(reason.idleDays, 'day')} ago (stall threshold ${reason.threshold})`
    }
}

export function renderDossier(dossier: GoalDossier): string {
    const { goal, status, milestones, milestoneProgress, openTodos, openBlockers, notes, recentProgress, nextStep } =
        dossier
    const lines: string[] = []

    lines.push(`Goal ${goal.id} (version ${dossier.version}) · ${goal.type} · "${goal.title}"`)

    const reasons = status.reasons.map(describeReason)
    lines.push(`Status: ${status.status}${reasons.length > 0 ? ` — ${reasons.join('; ')}` : ''}`)

    const dates = [`created ${day(goal.createdAt)}`]
    if (goal.dueDate) dates.push(`due ${goal.dueDate}`)
    if (goal.completedAt) dates.push(`completed ${day(goal.completedAt)}`)
    if (goal.archivedAt) dates.push(`archived ${day(goal.archivedAt)}`)
    lines.push(`Lifecycle: ${goal.lifecycle} · ${dates.join(' · ')}`)

    const fields: [string, string | null][] = [
        ['Description', goal.description],
        ['Motivation', goal.motivation],
        ['Success criteria', goal.successCriteria],
        ['Baseline', goal.baseline],
    ]
    for (const [label, value] of fields) {
        if (value) lines.push(`${label}: ${value}`)
    }

    lines.push('')
    lines.push(`Milestones (${milestoneProgress.done}/${milestoneProgress.total} done):`)
    if (milestones.length === 0) lines.push('  (none)')
    // Every pending milestone, and only the latest completed ones.
    const completed = milestones.filter((m) => m.status === 'done')
    const hidden = completed.slice(0, Math.max(0, completed.length - DOSSIER_DONE_MILESTONES_LIMIT))
    const hiddenDone = new Set(hidden.map((m) => m.id))
    if (hiddenDone.size > 0) lines.push(`  (${plural(hiddenDone.size, 'earlier completed milestone')} not listed)`)
    for (const m of milestones.filter((x) => !hiddenDone.has(x.id))) {
        const done = m.status === 'done'
        const when = done && m.completedAt ? ` · done ${day(m.completedAt)}` : m.dueDate ? ` · due ${m.dueDate}` : ''
        lines.push(`  [${done ? 'x' : ' '}] ${m.id} "${m.title}"${when}`)
    }

    lines.push(`Open todos (${openTodos.length}):`)
    if (openTodos.length === 0) lines.push('  (none)')
    for (const td of openTodos.slice(0, DOSSIER_OPEN_TODOS_LIMIT)) {
        const parts = [`  - ${td.id} "${td.title}"`]
        if (td.dueDate) parts.push(`due ${td.dueDate}`)
        if (td.milestoneId) parts.push(`milestone ${td.milestoneId}`)
        lines.push(parts.join(' · '))
    }
    if (openTodos.length > DOSSIER_OPEN_TODOS_LIMIT) {
        lines.push(`  ...and ${openTodos.length - DOSSIER_OPEN_TODOS_LIMIT} more`)
    }

    lines.push(`Open blockers (${openBlockers.length}):`)
    if (openBlockers.length === 0) lines.push('  (none)')
    for (const b of openBlockers.slice(0, DOSSIER_OPEN_BLOCKERS_LIMIT)) {
        const seen =
            b.occurrenceCount > 1
                ? `reported ${plural(b.occurrenceCount, 'time')}, first ${day(b.firstSeenAt)}, last ${day(b.lastSeenAt)}`
                : `reported ${day(b.firstSeenAt)}`
        lines.push(`  - ${b.id} "${b.title}" · ${seen}${b.description ? ` · ${b.description}` : ''}`)
    }

    if (openBlockers.length > DOSSIER_OPEN_BLOCKERS_LIMIT) {
        lines.push(`  ...and ${openBlockers.length - DOSSIER_OPEN_BLOCKERS_LIMIT} more`)
    }

    lines.push('')
    if (notes.version === 0) {
        lines.push('Notes: none yet. Start them with write_notes.')
    } else {
        lines.push(`Notes (version ${notes.version}; change them with edit_notes, base_version ${notes.version}):`)
        lines.push(NOTES_FENCE, notes.content, NOTES_FENCE)
    }

    lines.push('Timeline (latest first):')
    if (recentProgress.length === 0 && !goal.progressSummary) lines.push('  (none)')
    for (const e of recentProgress) {
        lines.push(`  - ${day(e.occurredAt)} · ${e.id} [${e.kind}] ${e.summary}`)
    }
    if (goal.progressSummary) {
        lines.push(`  Earlier (summary): ${goal.progressSummary.replace(/\n+/g, ' ')}`)
    }

    lines.push('')
    if (nextStep?.kind === 'todo') {
        lines.push(`Next step: todo ${nextStep.todo.id} "${nextStep.todo.title}"`)
    } else if (nextStep?.kind === 'milestone') {
        lines.push(`Next step: milestone ${nextStep.milestone.id} "${nextStep.milestone.title}" (no open todos)`)
    } else {
        lines.push('Next step: none planned')
    }

    return lines.join('\n')
}
