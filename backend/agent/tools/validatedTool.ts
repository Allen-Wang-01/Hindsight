// Wraps a goal chat tool: user check, zod argument validation, service error mapping.
import { z } from 'zod'
import type { Db } from '../../db/types.js'
import { DomainValidationError, NotFoundError } from '../../services/errors.js'
import type { MutationOptions } from '../../services/goalMutation.js'
import { createLogger } from '../../utils/logger.js'
import { toolError } from './types.js'
import type { ToolContext, ToolHandler, ToolOutcome } from './types.js'

const log = createLogger('goal-tools')

export interface Actor {
    userId: string
    /** Passed to every service write: source fields plus the database. */
    opts: MutationOptions & { db: Db }
}

function describeIssues(error: z.ZodError): string {
    return error.issues
        .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
        .join('; ')
}

/** NotFoundError → not_found, DomainValidationError → invalid_argument with its code, anything else → internal. */
export function validatedTool<S extends z.ZodType>(
    name: string,
    schema: S,
    db: Db,
    run: (args: z.infer<S>, actor: Actor) => Promise<ToolOutcome>,
): ToolHandler {
    return async (rawArgs: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> => {
        if (!ctx.userId) {
            return { result: toolError('internal', `${name} has no user to act for`) }
        }

        const parsed = schema.safeParse(rawArgs)
        if (!parsed.success) {
            return { result: toolError('invalid_argument', describeIssues(parsed.error)) }
        }

        const source = {
            runId: ctx.runId,
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        }
        try {
            return await run(parsed.data, { userId: ctx.userId, opts: { source, db } })
        } catch (err) {
            if (err instanceof NotFoundError) {
                return { result: toolError('not_found', err.message) }
            }
            if (err instanceof DomainValidationError) {
                return { result: toolError('invalid_argument', err.message, err.code) }
            }
            log.error('goal_tool_failed', {
                tool: name,
                error: err instanceof Error ? err.message : String(err),
            })
            return { result: toolError('internal', `${name} failed while running`) }
        }
    }
}
