// list_goal_conversations: the latest conversations linked to a goal, by time rather than similarity.
import type OpenAI from 'openai'
import { z } from 'zod'
import type { Session } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import * as sessionGoalRepo from '../../repositories/sessionGoalRepository.js'
import { getGoal } from '../../services/goalService.js'
import type { ToolHandler } from './types.js'
import { validatedTool } from './validatedTool.js'

export const GOAL_CONVERSATIONS_DEFAULT = 5
export const GOAL_CONVERSATIONS_MAX = 10

export const GOAL_CONVERSATION_TOOLS: OpenAI.Responses.Tool[] = [
    {
        type: 'function',
        name: 'list_goal_conversations',
        strict: false,
        description:
            'List the most recent earlier conversations about a goal, newest first, with their summaries. Use it for ' +
            '"what did we do the last few times" questions; use search_history to find a specific detail.',
        parameters: {
            type: 'object',
            properties: {
                goal_id: { type: 'string', description: 'Goal id from the active goal list or a dossier. Never invent one.' },
                limit: {
                    type: 'integer',
                    description: `How many conversations, default ${GOAL_CONVERSATIONS_DEFAULT}, at most ${GOAL_CONVERSATIONS_MAX}.`,
                },
            },
            required: ['goal_id'],
        },
    },
]

function summaryOf(session: Session): string {
    if (session.summarizedAt === null) return 'not summarized yet'
    const summary = session.summary?.trim() || 'nothing goal-related to keep'
    const stale = session.lastMessageAt !== null && session.summarizedAt < session.lastMessageAt
    return stale ? `${summary} (written before the latest messages)` : summary
}

export function createGoalConversationHandlers(db: Db): Record<string, ToolHandler> {
    return {
        list_goal_conversations: validatedTool(
            'list_goal_conversations',
            z.object({ goal_id: z.string().min(1), limit: z.number().int().min(1).optional() }),
            db,
            async (a, { userId, opts }) => {
                // Throws NotFoundError for an unknown or someone else's goal.
                await getGoal(userId, a.goal_id, db)
                const limit = Math.min(a.limit ?? GOAL_CONVERSATIONS_DEFAULT, GOAL_CONVERSATIONS_MAX)
                const sessions = await sessionGoalRepo.listSessionsForGoal(
                    userId,
                    a.goal_id,
                    { limit, ...(opts.source?.sessionId ? { excludeSessionId: opts.source.sessionId } : {}) },
                    db,
                )
                const conversations = sessions.map((s) => ({
                    session_id: s.id,
                    title: s.title,
                    last_message: (s.lastMessageAt ?? s.createdAt).toISOString().slice(0, 10),
                    summary: summaryOf(s),
                }))
                return {
                    result: {
                        goal_id: a.goal_id,
                        count: conversations.length,
                        conversations,
                        ...(conversations.length === 0 ? { note: 'No earlier conversations about this goal.' } : {}),
                    },
                    meta: { count: conversations.length },
                }
            },
        ),
    }
}
