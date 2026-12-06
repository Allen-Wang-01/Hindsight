// Readable one-line descriptions of goal memory changes, for the activity and memory tabs.
import type { MemoryChange } from '../types/api'

const FIELD_LABELS: Record<string, string> = {
    dueDate: 'due date',
    successCriteria: 'success criteria',
    milestoneId: 'milestone',
    occurrenceCount: 'times raised',
    occurredAt: 'date',
}

const ENTITY_LABELS: Record<MemoryChange['entity'], string> = {
    goal: 'goal',
    milestone: 'milestone',
    todo: 'todo',
    blocker: 'blocker',
    progress_event: 'progress entry',
}

function fieldLabel(field: string): string {
    return FIELD_LABELS[field] ?? field
}

function valueText(value: unknown): string {
    if (value === null || value === undefined || value === '') return 'none'
    if (typeof value === 'string') {
        // ISO timestamps (corrected progress times) read better as a date.
        const text = /^\d{4}-\d{2}-\d{2}T/.test(value) ? value.slice(0, 10) : value
        return text.length > 80 ? `${text.slice(0, 79)}…` : text
    }
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    return 'updated'
}

/** The title a create change carried, if any. */
function createdTitle(change: MemoryChange): string | null {
    const value = change.newValue as { title?: unknown } | null
    return value && typeof value.title === 'string' ? value.title : null
}

/** names: titles of the goal's milestones, todos and blockers, by id. */
export function memoryChangeText(change: MemoryChange, names: Map<string, string>): string {
    const entity = ENTITY_LABELS[change.entity]
    const name = createdTitle(change) ?? names.get(change.entityId) ?? null
    const subject = change.entity === 'goal' ? 'goal' : name ? `${entity} “${name}”` : entity

    if (change.kind === 'create') return change.entity === 'goal' ? 'Created the goal' : `Added ${subject}`
    if (change.kind === 'archive') return `Archived ${subject}`
    if (change.field === 'milestoneOrder') return 'Reordered milestones'
    if (change.field === 'todoOrder') return 'Reordered todos'
    const verb = change.kind === 'correction' ? 'Corrected' : 'Changed'
    if (!change.field) return `${verb} ${subject}`
    return `${verb} ${subject} ${fieldLabel(change.field)}: ${valueText(change.oldValue)} → ${valueText(change.newValue)}`
}
