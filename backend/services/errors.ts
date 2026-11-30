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

/** Another run is already answering in this session. */
export class SessionBusyError extends Error {
    constructor(readonly sessionId: string) {
        super(`session is busy: ${sessionId}`)
        this.name = 'SessionBusyError'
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
