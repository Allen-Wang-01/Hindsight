// Readable summaries of goal chat tool calls for the conversation view. The user never sees raw JSON.

export interface ToolDisplayField {
    label: string
    value: string
    /** Marks text an edit replaced (old) or put in (new). */
    tone?: 'old' | 'new'
}

/** One search_history result, without its score. */
export interface ToolDisplayHit {
    kind: 'progress' | 'conversation'
    date: string
    summary: string
    relatedness: 'strong' | 'weak'
    goalId: string | null
    goalTitle: string | null
    sessionId: string | null
    sessionTitle: string | null
}

export interface ToolDisplay {
    /** The action, e.g. "Recorded progress". */
    label: string
    /** What it acted on, e.g. a goal or todo title. */
    target: string | null
    fields: ToolDisplayField[]
    /** Why the call failed, in plain words. */
    error: string | null
    /** Results of a history search. */
    hits?: ToolDisplayHit[]
}

export interface DescribableCall {
    name: string
    arguments: unknown
    result: unknown
    ok: boolean
    errorCode: string | null
}

type Json = Record<string, unknown>

const LABELS: Record<string, string> = {
    get_goal_dossier: 'Read goal',
    create_goal: 'Created goal',
    update_goal: 'Updated goal',
    set_goal_lifecycle: 'Changed goal status',
    add_milestone: 'Added milestone',
    update_milestone: 'Updated milestone',
    complete_milestone: 'Completed milestone',
    add_todo: 'Added todo',
    update_todo: 'Updated todo',
    set_todo_status: 'Changed todo',
    record_progress: 'Recorded progress',
    correct_progress: 'Corrected progress',
    report_blocker: 'Noted blocker',
    resolve_blocker: 'Resolved blocker',
    resolve_proposal: 'Answered a proposal',
    search_history: 'Searched history',
    remember: 'Remembered',
    update_memory: 'Updated memory',
    forget: 'Forgot',
    load_skill: 'Loaded skill',
    list_goal_conversations: 'Listed conversations',
    read_notes: 'Read notes',
    edit_notes: 'Updated notes',
    write_notes: 'Wrote notes',
}

/** The label shown while a tool is still running; arguments are a parsed object or raw JSON text. */
export function toolLabel(name: string, args?: unknown): string {
    if (name === 'record_progress' && str(obj(parseArgs(args)).continue_progress_id)) return 'Updated progress'
    return LABELS[name] ?? name
}

function parseArgs(args: unknown): unknown {
    if (typeof args !== 'string') return args
    try {
        return JSON.parse(args) as unknown
    } catch {
        return null
    }
}

const REASONS: Record<string, string> = {
    invalid_title: 'The title was empty or too long',
    invalid_date: 'The date was not valid',
    invalid_type: 'The goal type was not valid',
    goal_not_active: 'The goal is no longer active',
    goal_already_archived: 'The goal is already archived',
    goal_already_active: 'The goal is already active',
    todo_not_open: 'The todo is not open',
    invalid_reference: 'It pointed at something that does not exist',
    proposal_not_pending: 'The proposal was already answered',
    proposal_expired: 'The proposal had expired',
    proposal_same_run: 'A change needs your confirmation in a later message',
    not_correctable: 'Only recorded progress can be corrected',
    invalid_content: 'The text was empty',
    content_too_long: 'The text was too long',
    memory_full: 'Memory is full; older memories need to be merged or forgotten first',
    memory_not_active: 'That memory was already forgotten',
    memory_already_active: 'That memory is already active',
    stale_version: 'The notes had changed since they were read',
    no_match: 'The text to replace was not found in the notes',
    multiple_matches: 'The text to replace appears more than once in the notes',
    notes_too_long: 'The notes would be too long',
    empty_edit: 'The edit changed nothing',
    progress_not_continuable: 'That progress entry can no longer be extended',
}

const ERRORS: Record<string, string> = {
    not_found: 'It was not found',
    invalid_argument: 'The request was not valid',
    timeout: 'It took too long and was stopped',
    internal: 'Something went wrong on the server',
    duplicate_call: 'The same call was already made, so it was skipped',
}

function obj(value: unknown): Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function str(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

function dateText(value: unknown): string {
    if (value === null) return 'none'
    const s = str(value)
    if (!s) return 'none'
    return /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s
}

/** Was / Now for a progress correction; calls saved before `before` existed show the arguments. */
function progressCorrection(args: Json, result: Json): Pick<ToolDisplay, 'target' | 'fields'> {
    const now = obj(result.progress)
    const was = obj(result.before)
    if (!('before' in result)) {
        return { target: str(now.summary), fields: argFields(args, [['summary', 'Now reads'], ['occurred_at', 'Date', 'date']]) }
    }
    const fields: ToolDisplayField[] = []
    const summaryChanged = str(was.summary) !== str(now.summary)
    if (summaryChanged) {
        fields.push({ label: 'Was', value: str(was.summary) ?? 'none', tone: 'old' })
        fields.push({ label: 'Now', value: str(now.summary) ?? 'none', tone: 'new' })
    }
    if (dateText(was.occurred_at) !== dateText(now.occurred_at)) {
        fields.push({ label: 'Date', value: `${dateText(was.occurred_at)} → ${dateText(now.occurred_at)}` })
    }
    return { target: summaryChanged ? null : str(now.summary), fields }
}

function errorText(call: DescribableCall): string {
    const error = obj(obj(call.result).error)
    const reason = str(error.reason)
    if (reason && REASONS[reason]) return REASONS[reason]
    if (call.errorCode === 'not_found') {
        const entity = str(error.message)?.split(' not found')[0]
        return entity ? `The ${entity.replace('_', ' ')} was not found` : ERRORS.not_found!
    }
    return ERRORS[call.errorCode ?? ''] ?? 'The call failed'
}

/** Field rows for the argument keys present, in order. */
function argFields(args: Json, rows: [key: string, label: string, kind?: 'date'][]): ToolDisplayField[] {
    const out: ToolDisplayField[] = []
    for (const [key, label, kind] of rows) {
        if (!(key in args)) continue
        const value = args[key]
        out.push({ label, value: kind === 'date' ? dateText(value) : (str(value) ?? 'none') })
    }
    return out
}

function pendingFields(result: Json): ToolDisplayField[] {
    const pending = obj(result.pending_confirmation)
    const changes = Array.isArray(pending.changes) ? pending.changes.filter((c): c is string => typeof c === 'string') : []
    return changes.length > 0 ? [{ label: 'Waiting for confirmation', value: changes.join('; ') }] : []
}

/** The goal title from a rendered dossier's first line: Goal <id> (version n) · type · "title". */
function dossierTitle(result: Json): string | null {
    const first = str(result.dossier)?.split('\n')[0] ?? ''
    const match = /· "(.*)"$/.exec(first)
    return match?.[1] ?? null
}

/** Each edit as the text it replaced and the text it put in. */
function noteEditFields(args: Json): ToolDisplayField[] {
    const edits = Array.isArray(args.edits) ? args.edits.map(obj) : []
    return edits.flatMap((e) => {
        const was = str(e.old_text)
        const now = str(e.new_text)
        if (!was) return []
        const old = { label: now ? 'Was' : 'Removed', value: was, tone: 'old' as const }
        return now ? [old, { label: 'Now', value: now, tone: 'new' as const }] : [old]
    })
}

function hitsOf(result: Json): ToolDisplayHit[] {
    const rows = Array.isArray(result.results) ? result.results.map(obj) : []
    return rows.map((r) => ({
        kind: r.kind === 'conversation' ? 'conversation' : 'progress',
        date: str(r.date) ?? '',
        summary: str(r.summary) ?? '',
        relatedness: r.relatedness === 'strong' ? 'strong' : 'weak',
        goalId: str(r.goal_id),
        goalTitle: str(r.goal_title),
        sessionId: str(r.session_id),
        sessionTitle: str(r.session_title),
    }))
}

/** Kind and end date of a remembered item, from its view or the call's arguments. */
function memoryFields(memory: Json): ToolDisplayField[] {
    const fields: ToolDisplayField[] = []
    const kind = str(memory.kind)
    if (kind) fields.push({ label: 'Kind', value: kind })
    if (str(memory.valid_until)) fields.push({ label: 'Until', value: dateText(memory.valid_until) })
    return fields
}

function describe(call: DescribableCall): Omit<ToolDisplay, 'error'> {
    const args = obj(call.arguments)
    const result = obj(call.result)
    const correction = args.correction === true

    switch (call.name) {
        case 'get_goal_dossier':
            return {
                label: 'Read goal',
                target: dossierTitle(result),
                fields: typeof result.version === 'number' ? [{ label: 'Version', value: String(result.version) }] : [],
            }
        case 'create_goal': {
            const milestones = Array.isArray(args.milestones) ? args.milestones.length : 0
            const todos = Array.isArray(args.todos) ? args.todos.length : 0
            return {
                label: 'Created goal',
                target: str(args.title),
                fields: [
                    ...argFields(args, [['type', 'Type'], ['due_date', 'Due date', 'date']]),
                    { label: 'Plan', value: `${milestones} milestone${milestones === 1 ? '' : 's'}, ${todos} todo${todos === 1 ? '' : 's'}` },
                ],
            }
        }
        case 'update_goal': {
            const applied = 'goal' in result
            return {
                label: correction ? 'Corrected goal' : applied ? 'Updated goal' : 'Proposed a goal change',
                target: str(obj(result.goal).title),
                fields: [
                    ...(applied
                        ? argFields(args, [
                              ['description', 'Description'],
                              ['motivation', 'Motivation'],
                              ['baseline', 'Baseline'],
                          ])
                        : []),
                    ...pendingFields(result),
                ],
            }
        }
        case 'set_goal_lifecycle': {
            const action = str(args.action)
            const label =
                action === 'reopen' ? 'Reopened goal' : action === 'complete' ? 'Proposed completing the goal' : 'Proposed archiving the goal'
            return { label, target: str(obj(result.goal).title), fields: pendingFields(result) }
        }
        case 'add_milestone':
            return {
                label: 'Added milestone',
                target: str(args.title),
                fields: argFields(args, [['due_date', 'Due date', 'date']]),
            }
        case 'update_milestone':
            return {
                label: correction ? 'Corrected milestone' : 'Updated milestone',
                target: str(obj(result.milestone).title) ?? str(args.title),
                fields: [...('milestone' in result ? argFields(args, [['title', 'Name']]) : []), ...pendingFields(result)],
            }
        case 'complete_milestone':
            return { label: 'Completed milestone', target: str(obj(result.milestone).title), fields: [] }
        case 'add_todo':
            return {
                label: 'Added todo',
                target: str(args.title),
                fields: argFields(args, [['due_date', 'Due date', 'date']]),
            }
        case 'update_todo':
            return {
                label: correction ? 'Corrected todo' : 'Updated todo',
                target: str(obj(result.todo).title) ?? str(args.title),
                fields: argFields(args, [['title', 'Text'], ['due_date', 'Due date', 'date']]),
            }
        case 'set_todo_status': {
            const status = str(args.status)
            const label = status === 'done' ? 'Checked off todo' : status === 'dropped' ? 'Dropped todo' : 'Reopened todo'
            return { label, target: str(obj(result.todo).title), fields: [] }
        }
        case 'record_progress':
            return {
                label: str(args.continue_progress_id) ? 'Updated progress' : 'Recorded progress',
                target: str(args.summary),
                fields: 'occurred_at' in args ? [{ label: 'Date', value: dateText(args.occurred_at) }] : [],
            }
        case 'correct_progress':
            return { label: 'Corrected progress', ...progressCorrection(args, result) }
        case 'report_blocker': {
            const blocker = obj(result.blocker)
            const count = typeof blocker.occurrence_count === 'number' ? blocker.occurrence_count : null
            return {
                label: 'Noted blocker',
                target: str(blocker.title) ?? str(args.title),
                fields: count && count > 1 ? [{ label: 'Times raised', value: String(count) }] : [],
            }
        }
        case 'resolve_blocker':
            return { label: 'Resolved blocker', target: str(obj(result.blocker).title), fields: [] }
        case 'resolve_proposal': {
            const outcome = str(result.outcome)
            const label =
                outcome === 'applied' ? 'Confirmed a change' : outcome === 'rejected' ? 'Rejected a change' : 'Change not applied'
            const changes = Array.isArray(result.changes) ? result.changes.filter((c): c is string => typeof c === 'string') : []
            return {
                label,
                target: null,
                fields: [
                    ...(changes.length > 0 ? [{ label: 'Changes', value: changes.join('; ') }] : []),
                    ...(outcome === 'stale' ? [{ label: 'Why', value: 'The goal changed after it was proposed' }] : []),
                ],
            }
        }
        case 'search_history': {
            const hits = hitsOf(result)
            return {
                label: 'Searched history',
                target: str(args.query),
                fields: 'count' in result ? [{ label: 'Found', value: String(hits.length) }] : [],
                hits,
            }
        }
        case 'remember': {
            const memory = obj(result.memory)
            return {
                label: 'Remembered',
                target: str(memory.content) ?? str(args.content),
                fields: memoryFields(memory.kind !== undefined ? memory : args),
            }
        }
        case 'update_memory': {
            const memory = obj(result.memory)
            const before = obj(result.before)
            const fields: ToolDisplayField[] = []
            const was = str(before.content)
            if (was && was !== str(memory.content)) fields.push({ label: 'Was', value: was })
            if ('kind' in args && before.kind !== memory.kind) fields.push({ label: 'Kind', value: str(memory.kind) ?? 'none' })
            if ('valid_until' in args && before.valid_until !== memory.valid_until) {
                fields.push({ label: 'Until', value: dateText(memory.valid_until ?? null) })
            }
            return { label: 'Updated memory', target: str(memory.content) ?? str(args.content), fields }
        }
        case 'forget':
            return { label: 'Forgot', target: str(obj(result.forgotten).content), fields: [] }
        case 'list_goal_conversations': {
            const rows = Array.isArray(result.conversations) ? result.conversations.map(obj) : []
            return {
                label: 'Listed conversations',
                target: null,
                fields: rows.map((r) => ({ label: str(r.last_message) ?? '', value: str(r.title) ?? 'Untitled conversation' })),
            }
        }
        case 'read_notes':
            return { label: 'Read notes', target: null, fields: [] }
        case 'edit_notes':
            return { label: 'Updated notes', target: null, fields: noteEditFields(args) }
        case 'write_notes': {
            const lines = typeof args.content === 'string' ? args.content.trim().split('\n').length : 0
            return { label: 'Wrote notes', target: null, fields: [{ label: 'Length', value: `${lines} line${lines === 1 ? '' : 's'}` }] }
        }
        case 'load_skill':
            return { label: 'Loaded skill', target: str(result.skill) ?? str(args.name), fields: [] }
        default:
            return { label: toolLabel(call.name), target: null, fields: [] }
    }
}

export function describeToolCall(call: DescribableCall): ToolDisplay {
    if (!call.ok) {
        // A failed call keeps what it tried to do from its arguments.
        const tried = describe({ ...call, result: {} })
        return { label: toolLabel(call.name, call.arguments), target: tried.target, fields: [], error: errorText(call) }
    }
    return { ...describe(call), error: null }
}
