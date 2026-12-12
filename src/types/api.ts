// Response shapes of the backend JSON API. Dates arrive as ISO strings; calendar dates as 'YYYY-MM-DD'.

// ---------- conversations ----------

export interface ConversationSummary {
    id: string
    title: string | null
    lastMessageAt: string | null
    createdAt: string
}

/** A tool call summarised by the server for display. */
/** One history search result. */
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
    label: string
    target: string | null
    /** tone marks text a notes edit replaced (old) or put in (new). */
    fields: { label: string; value: string; tone?: 'old' | 'new' }[]
    error: string | null
    /** Present for history searches. */
    hits?: ToolDisplayHit[]
}

/** A dossier a reply had loaded. */
export interface LoadedGoal {
    goalId: string
    title: string
    version: number
    /** working_set: already in the conversation; read: read during this reply. */
    how: 'working_set' | 'read'
}

export interface MessageToolCall {
    turn: number
    seq: number
    name: string
    arguments: unknown
    ok: boolean
    errorCode: string | null
    goalId: string | null
    /** The proposal this call made, extended or resolved. */
    proposalId: string | null
    /** The call changed a goal or a user memory right away. */
    memoryWrite: boolean
    durationMs: number
    display: ToolDisplay
}

export interface ConversationMessage {
    id: string
    role: 'user' | 'assistant'
    content: string
    runId: string | null
    turns: { turn: number; text: string }[] | null
    stopReason: string | null
    /** Assistant messages: the goal dossiers the reply had. */
    loadedGoals: LoadedGoal[]
    occurredAt: string
    toolCalls: MessageToolCall[]
}

export interface ConversationDetail {
    session: ConversationSummary & { activeRunId: string | null }
    messages: ConversationMessage[]
    /** Proposals referenced by the tool calls. */
    proposals: Proposal[]
    /** Titles of the goals the tool calls touched, by id. */
    goalTitles: Record<string, string>
}

// ---------- proposals ----------

export type ProposalStatus = 'pending' | 'applied' | 'rejected' | 'superseded' | 'stale' | 'expired'

export interface Proposal {
    id: string
    goalId: string
    sessionId: string | null
    status: ProposalStatus
    /** One readable line per change, e.g. "due date: 2027-07-05 → 2027-12-01". */
    changes: string[]
    proposedAt: string
    expiresAt: string
    resolvedAt: string | null
    resolvedVia: 'card' | 'chat' | null
}

export interface ProposalResolution {
    proposal: Proposal
    outcome: 'applied' | 'stale' | 'rejected'
}

export interface SendMessageRequest {
    sessionId?: string
    text: string
    preloadGoalIds?: string[]
    /** The feed card a new conversation is opened from. */
    suggestionId?: string
    faults?: string[]
}

export interface SendMessageResponse {
    sessionId: string
    runId: string
    streamUrl: string
}

export interface ConversationConfig {
    model: string
    faultInjectionEnabled: boolean
    toolNames: string[]
}

// ---------- goals ----------

export type GoalType = 'learning' | 'project'
export type GoalLifecycle = 'active' | 'completed' | 'archived'
export type GoalStatus = 'achieved' | 'archived' | 'off_track' | 'stalled' | 'in_progress'

export interface Goal {
    id: string
    type: GoalType
    title: string
    description: string | null
    motivation: string | null
    successCriteria: string | null
    baseline: string | null
    dueDate: string | null
    lifecycle: GoalLifecycle
    version: number
    /** Earlier progress folded into one summary. */
    progressSummary: string | null
    completedAt: string | null
    archivedAt: string | null
    createdAt: string
    updatedAt: string
}

export interface Milestone {
    id: string
    goalId: string
    title: string
    dueDate: string | null
    position: number
    status: 'pending' | 'done'
    completedAt: string | null
}

export interface Todo {
    id: string
    goalId: string
    milestoneId: string | null
    title: string
    dueDate: string | null
    position: number
    status: 'open' | 'done' | 'dropped'
    completedAt: string | null
}

export interface Blocker {
    id: string
    goalId: string
    title: string
    description: string | null
    status: 'open' | 'resolved'
    occurrenceCount: number
    firstSeenAt: string
    lastSeenAt: string
    resolvedAt: string | null
    sourceSessionId: string | null
}

export interface ProgressEvent {
    id: string
    goalId: string
    kind: 'progress' | 'todo_done' | 'milestone_done'
    summary: string
    details: Record<string, unknown>
    todoId: string | null
    milestoneId: string | null
    occurredAt: string
    sourceSessionId: string | null
    sourceRunId: string | null
    sourceSuggestionId: string | null
}

export interface MemoryChange {
    id: string
    goalId: string
    entity: 'goal' | 'milestone' | 'todo' | 'blocker' | 'progress_event'
    entityId: string
    kind: 'create' | 'update' | 'correction' | 'archive'
    field: string | null
    oldValue: unknown
    newValue: unknown
    occurredAt: string
    sourceSessionId: string | null
    sourceRunId: string | null
    sourceSuggestionId: string | null
}

export type StatusReason =
    | { code: 'goal_overdue'; dueDate: string; daysOverdue: number }
    | { code: 'milestone_overdue'; milestoneId: string; title: string; dueDate: string; daysOverdue: number }
    | { code: 'idle'; idleDays: number; threshold: number; since: 'progress' | 'created' }

export interface StatusResult {
    status: GoalStatus
    reasons: StatusReason[]
}

export interface MilestoneProgress {
    done: number
    total: number
}

export type NextStep = { kind: 'todo'; todo: Todo } | { kind: 'milestone'; milestone: Milestone } | null

export interface GoalCard {
    goal: Goal
    status: StatusResult
    milestoneProgress: MilestoneProgress
    nextStep: NextStep
    lastProgressAt: string | null
    openBlockerCount: number
}

export interface GoalDetail {
    goal: Goal
    version: number
    status: StatusResult
    milestones: Milestone[]
    milestoneProgress: MilestoneProgress
    openTodos: Todo[]
    doneTodos: Todo[]
    openBlockers: Blocker[]
    notes: GoalNotes
    /** Not yet folded into goal.progressSummary, newest first. */
    recentProgress: ProgressEvent[]
    nextStep: NextStep
    /** Titles of conversations the detail refers to; a missing id means the conversation was deleted. */
    sessionTitles: Record<string, string | null>
}

/** A goal's notes: Markdown the agent keeps. Version 0 means none yet. */
export interface GoalNotes {
    content: string
    version: number
    updatedAt: string | null
    sourceSessionId: string | null
}

export type ActivityItem =
    | { type: 'progress'; occurredAt: string; id: string; event: ProgressEvent }
    | { type: 'change'; occurredAt: string; id: string; change: MemoryChange }

export interface ActivityPage {
    items: ActivityItem[]
    nextCursor: string | null
}

export interface GoalMemory {
    version: number
    /** The dossier text exactly as the agent reads it. */
    rendered: string
    /** Newest first, every status. */
    proposals: Proposal[]
    sessionTitles: Record<string, string | null>
}

export interface MemoryChangePage {
    items: MemoryChange[]
    nextCursor: string | null
    sessionTitles: Record<string, string | null>
}

// ---------- user memory ----------

export type UserMemoryKind = 'fact' | 'preference' | 'context'

export interface UserMemory {
    id: string
    kind: UserMemoryKind
    content: string
    /** Last day it holds, 'YYYY-MM-DD'. */
    validUntil: string | null
    status: 'active' | 'archived'
    source: 'chat' | 'panel'
    sourceSessionId: string | null
    createdAt: string
    updatedAt: string
}

export interface UserMemoryList {
    valid: UserMemory[]
    expired: UserMemory[]
    /** Forgotten by the agent; can be restored. */
    archived: UserMemory[]
    sessionTitles: Record<string, string | null>
    limits: { maxMemories: number; maxLength: number; validCount: number }
}

export interface UserMemoryInput {
    kind: UserMemoryKind
    content: string
    validUntil: string | null
}

export interface UserMemoryValue {
    kind: UserMemoryKind
    content: string
    validUntil: string | null
}

export interface UserMemoryChange {
    id: string
    memoryId: string
    kind: 'create' | 'update' | 'archive' | 'restore' | 'delete'
    /** Both are null for a memory the user deleted. */
    oldValue: UserMemoryValue | null
    newValue: UserMemoryValue | null
    occurredAt: string
    sourceSessionId: string | null
}

export interface UserMemoryChangePage {
    items: UserMemoryChange[]
    nextCursor: string | null
    sessionTitles: Record<string, string | null>
}

// ---------- tracking ----------

export interface GoalRef {
    id: string
    title: string
}

export interface WeekOverview {
    weekStart: string
    weekEnd: string
    today: string
    todos: { todo: Todo; goal: GoalRef }[]
    /** Open todos with no due date, and undated todos completed this week. */
    undatedTodos: { todo: Todo; goal: GoalRef }[]
    upcomingMilestones: { milestone: Milestone; goal: GoalRef; daysUntilDue: number }[]
    goals: {
        goal: GoalRef & { type: GoalType }
        status: StatusResult
        milestoneProgress: MilestoneProgress
        progressThisWeek: number
    }[]
}

export type FeedCardSource = 'rule' | 'extraction' | 'reflection'

export type DismissReason = 'not_now' | 'not_relevant' | 'already_done'

export interface FeedCard {
    id: string
    source: FeedCardSource
    kind: string
    goal: GoalRef | null
    title: string
    body: string
    facts: Record<string, unknown>
    chatOpener: string | null
    /** One readable line per "Do it" action; null when the card has none. */
    actions: string[] | null
    raisedAt: string
}

export interface FeedResponse {
    cards: FeedCard[]
}

export type ExecuteResult =
    | { outcome: 'executed'; id: string; goalId: string; version: number }
    | { outcome: 'stale'; id: string; goalId: string; reason: string }

export interface DismissResult {
    id: string
    status: 'snoozed' | 'dismissed'
}
