export class NotFoundError extends Error {
    constructor(
        readonly entity: string,
        readonly id: string,
    ) {
        super(`${entity} not found: ${id}`)
        this.name = 'NotFoundError'
    }
}

export type DomainErrorCode =
    | 'invalid_title'
    | 'invalid_date'
    | 'invalid_type'
    | 'goal_not_active'
    | 'goal_already_archived'
    | 'goal_already_active'
    | 'invalid_order'
    | 'todo_not_open'
    | 'invalid_reference'
    | 'empty_message'
    | 'proposal_not_pending'
    | 'proposal_expired'
    | 'proposal_same_run'
    | 'not_correctable'
    | 'invalid_content'
    | 'content_too_long'
    | 'memory_full'
    | 'memory_not_active'
    | 'memory_already_active'
    | 'stale_version'
    | 'no_match'
    | 'multiple_matches'
    | 'notes_too_long'
    | 'empty_edit'
    | 'progress_not_continuable'
    | 'suggestion_not_active'
    | 'suggestion_no_actions'

/** Another run is already answering in this session. */
export class SessionBusyError extends Error {
    constructor(readonly sessionId: string) {
        super(`session is busy: ${sessionId}`)
        this.name = 'SessionBusyError'
    }
}

/** The agent run failed after the session and user message were saved; carries their ids. */
export class ConversationRunError extends Error {
    constructor(
        readonly sessionId: string,
        readonly runId: string,
        cause: unknown,
    ) {
        super(`run failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
        this.name = 'ConversationRunError'
    }
}

export class DomainValidationError extends Error {
    constructor(
        readonly code: DomainErrorCode,
        message: string,
    ) {
        super(message)
        this.name = 'DomainValidationError'
    }
}
