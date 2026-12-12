import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import { goals } from './goals.js'
import { users } from './users.js'

export const MESSAGE_ROLES = ['user', 'assistant'] as const
export type MessageRole = (typeof MESSAGE_ROLES)[number]

/** One cached dossier. Array order is recency: the most recently used entry is last. */
export interface WorkingSetEntry {
    goalId: string
    version: number
    rendered: string
}

/** A dossier the reply had: from the working set at the start, or read during the run. */
export interface LoadedGoal {
    goalId: string
    title: string
    version: number
    how: 'working_set' | 'read'
}

/** The narration of one turn of an assistant message. */
export interface MessageTurn {
    turn: number
    text: string
}

export const sessions = pgTable(
    'sessions',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        title: text('title'),
        workingSet: jsonb('working_set').$type<WorkingSetEntry[]>().notNull().default([]),
        // Names of skills loaded with load_skill in this conversation.
        loadedSkills: jsonb('loaded_skills').$type<string[]>().notNull().default([]),
        // Business time.
        lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
        // Run lock: the run currently answering in this session, null when idle. Real time.
        activeRunId: text('active_run_id'),
        activeRunStartedAt: timestamp('active_run_started_at', { withTimezone: true }),
        // Conversation summary for retrieval; empty when nothing goal-related was said. Business time.
        summary: text('summary'),
        summarizedAt: timestamp('summarized_at', { withTimezone: true }),
        // The feed card this conversation was opened from.
        originSuggestionId: text('origin_suggestion_id'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [index('sessions_user_last_message_idx').on(t.userId, t.lastMessageAt.desc())],
)

export const messages = pgTable(
    'messages',
    {
        id: text('id').primaryKey(),
        sessionId: text('session_id')
            .notNull()
            .references(() => sessions.id, { onDelete: 'cascade' }),
        role: text('role').$type<MessageRole>().notNull(),
        content: text('content').notNull(),
        runId: text('run_id'),
        // Assistant messages only.
        turns: jsonb('turns').$type<MessageTurn[]>(),
        stopReason: text('stop_reason'),
        loadedGoals: jsonb('loaded_goals').$type<LoadedGoal[]>(),
        // Business time.
        occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index('messages_session_occurred_idx').on(t.sessionId, t.occurredAt)],
)

export const messageToolCalls = pgTable(
    'message_tool_calls',
    {
        id: text('id').primaryKey(),
        messageId: text('message_id')
            .notNull()
            .references(() => messages.id, { onDelete: 'cascade' }),
        // Copied from the message for per-session queries; no foreign key.
        sessionId: text('session_id').notNull(),
        turn: integer('turn').notNull(),
        seq: integer('seq').notNull(),
        name: text('name').notNull(),
        // Parsed arguments, or the raw string when they were not valid JSON.
        arguments: jsonb('arguments').$type<unknown>(),
        result: jsonb('result').$type<unknown>(),
        ok: boolean('ok').notNull(),
        errorCode: text('error_code'),
        goalId: text('goal_id'),
        goalVersion: integer('goal_version'),
        // The proposal the call made, extended or resolved; no foreign key.
        proposalId: text('proposal_id'),
        durationMs: integer('duration_ms').notNull(),
        // Business time.
        occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    },
    (t) => [
        index('message_tool_calls_message_turn_seq_idx').on(t.messageId, t.turn, t.seq),
        index('message_tool_calls_session_occurred_idx').on(t.sessionId, t.occurredAt),
    ],
)

export const SESSION_GOAL_SOURCES = ['tool', 'preload', 'inferred'] as const
export type SessionGoalSource = (typeof SESSION_GOAL_SOURCES)[number]

/** Which goals a conversation was about: a goal tool call, a goal preloaded into a new conversation, or inferred after it. */
export const sessionGoals = pgTable(
    'session_goals',
    {
        sessionId: text('session_id')
            .notNull()
            .references(() => sessions.id, { onDelete: 'cascade' }),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        // How the link was first made.
        source: text('source').$type<SessionGoalSource>().notNull(),
        // Business time.
        firstLinkedAt: timestamp('first_linked_at', { withTimezone: true }).notNull(),
        lastLinkedAt: timestamp('last_linked_at', { withTimezone: true }).notNull(),
    },
    (t) => [primaryKey({ columns: [t.sessionId, t.goalId] }), index('session_goals_goal_idx').on(t.goalId)],
)

export type Session = typeof sessions.$inferSelect
export type NewSession = typeof sessions.$inferInsert
export type Message = typeof messages.$inferSelect
export type NewMessage = typeof messages.$inferInsert
export type MessageToolCall = typeof messageToolCalls.$inferSelect
export type NewMessageToolCall = typeof messageToolCalls.$inferInsert
export type SessionGoal = typeof sessionGoals.$inferSelect
