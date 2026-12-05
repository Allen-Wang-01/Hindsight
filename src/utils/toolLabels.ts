// Short English labels for goal chat tool calls, shown as chips in the conversation.

const LABELS: Record<string, string> = {
    get_goal_dossier: 'Read goal',
    create_goal: 'Created goal',
    update_goal: 'Updated goal',
    add_milestone: 'Added milestone',
    update_milestone: 'Updated milestone',
    complete_milestone: 'Completed milestone',
    add_todo: 'Added todo',
    update_todo: 'Updated todo',
    record_progress: 'Recorded progress',
    report_blocker: 'Noted blocker',
    resolve_blocker: 'Resolved blocker',
}

const LIFECYCLE_LABELS: Record<string, string> = {
    complete: 'Completed goal',
    archive: 'Archived goal',
    reopen: 'Reopened goal',
}

const TODO_STATUS_LABELS: Record<string, string> = {
    done: 'Checked off todo',
    open: 'Reopened todo',
    dropped: 'Dropped todo',
}

function argsOf(args: unknown): Record<string, unknown> {
    return args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
}

/** The action, e.g. "Created goal". */
export function toolLabel(name: string, args: unknown): string {
    const a = argsOf(args)
    if (name === 'set_goal_lifecycle') return LIFECYCLE_LABELS[String(a.action)] ?? 'Changed goal status'
    if (name === 'set_todo_status') return TODO_STATUS_LABELS[String(a.status)] ?? 'Changed todo'
    return LABELS[name] ?? name
}

/** A short detail from the arguments, e.g. the new goal's title. */
export function toolDetail(args: unknown): string | null {
    const a = argsOf(args)
    for (const key of ['title', 'summary']) {
        const value = a[key]
        if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return null
}
