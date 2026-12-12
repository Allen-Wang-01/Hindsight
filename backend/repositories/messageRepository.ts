// Scoped by sessionId; callers verify session ownership first. Functions named ...ByUser filter by the owner themselves.
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq } from 'drizzle-orm'
import { pg } from '../db/client.js'
import {
    messageToolCalls,
    messages,
    sessions,
    type Message,
    type MessageToolCall,
    type NewMessage,
    type NewMessageToolCall,
} from '../db/schema/index.js'
import * as sessionGoalRepo from './sessionGoalRepository.js'
import type { Db } from '../db/types.js'

export type MessageWithToolCalls = Message & { toolCalls: MessageToolCall[] }

export type NewUserMessage = Pick<NewMessage, 'sessionId' | 'content' | 'runId' | 'occurredAt'>

export type NewAssistantMessage = Pick<
    NewMessage,
    'sessionId' | 'content' | 'runId' | 'turns' | 'stopReason' | 'loadedGoals' | 'occurredAt'
>

export type NewToolCall = Omit<NewMessageToolCall, 'id' | 'messageId' | 'sessionId'>

export async function insertUserMessage(values: NewUserMessage, db: Db = pg): Promise<Message> {
    const [row] = await db
        .insert(messages)
        .values({ ...values, id: randomUUID(), role: 'user' })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

/** Writes the assistant message and its tool calls in one transaction. */
export async function insertAssistantMessage(
    values: NewAssistantMessage,
    toolCalls: NewToolCall[],
    db: Db = pg,
): Promise<MessageWithToolCalls> {
    return db.transaction(async (tx) => {
        const [message] = await tx
            .insert(messages)
            .values({ ...values, id: randomUUID(), role: 'assistant' })
            .returning()
        if (!message) throw new Error('Insert returned no row')

        const calls =
            toolCalls.length === 0
                ? []
                : await tx
                      .insert(messageToolCalls)
                      .values(
                          toolCalls.map((call) => ({
                              ...call,
                              id: randomUUID(),
                              messageId: message.id,
                              sessionId: message.sessionId,
                          })),
                      )
                      .returning()

        const links = calls.flatMap((c) => (c.goalId ? [{ goalId: c.goalId, source: 'tool' as const, at: c.occurredAt }] : []))
        await sessionGoalRepo.link(message.sessionId, links, tx)

        return { ...message, toolCalls: sortCalls(calls) }
    })
}

/** The whole conversation in order, each message with its tool calls. */
export async function listBySession(sessionId: string, db: Db = pg): Promise<MessageWithToolCalls[]> {
    const rows = await db
        .select()
        .from(messages)
        .where(eq(messages.sessionId, sessionId))
        .orderBy(asc(messages.occurredAt), asc(messages.createdAt))

    const calls = await db
        .select()
        .from(messageToolCalls)
        .where(eq(messageToolCalls.sessionId, sessionId))

    const byMessage = new Map<string, MessageToolCall[]>()
    for (const call of calls) {
        const list = byMessage.get(call.messageId) ?? []
        list.push(call)
        byMessage.set(call.messageId, list)
    }

    return rows.map((row) => ({ ...row, toolCalls: sortCalls(byMessage.get(row.id) ?? []) }))
}

/** The text of the user's latest messages across their conversations, newest first. */
export async function listRecentUserTextsByUser(userId: string, limit: number, db: Db = pg): Promise<string[]> {
    const rows = await db
        .select({ content: messages.content })
        .from(messages)
        .innerJoin(sessions, eq(sessions.id, messages.sessionId))
        .where(and(eq(sessions.userId, userId), eq(messages.role, 'user')))
        .orderBy(desc(messages.occurredAt))
        .limit(limit)
    return rows.map((r) => r.content)
}

function sortCalls(calls: MessageToolCall[]): MessageToolCall[] {
    return [...calls].sort((a, b) => a.turn - b.turn || a.seq - b.seq)
}
