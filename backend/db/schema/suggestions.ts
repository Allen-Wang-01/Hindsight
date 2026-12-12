import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { goals } from './goals.js'
import { users } from './users.js'

export const SUGGESTION_SOURCES = ['rule', 'extraction', 'reflection'] as const
export type SuggestionSource = (typeof SUGGESTION_SOURCES)[number]

export const SUGGESTION_STATUSES = [
    'active',
    'snoozed',
    'dismissed',
    'chatted',
    'executed',
    'resolved',
    'expired',
    'stale',
] as const
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number]

export const DISMISS_REASONS = ['not_now', 'not_relevant', 'already_done'] as const
export type DismissReason = (typeof DISMISS_REASONS)[number]

/** Where the card's claim comes from: ids of progress entries, conversations, blockers, milestones. */
export interface SuggestionBasis {
    progressEventIds?: string[]
    sessionIds?: string[]
    blockerIds?: string[]
    milestoneIds?: string[]
}

/** One operation a card runs on "Do it". Titles are kept for display; `before` is checked when it runs. */
export type SuggestionAction =
    | { op: 'add_todo'; title: string; dueDate?: string | null; milestoneId?: string | null; milestoneTitle?: string | null }
    | {
          op: 'set_todo_due'
          todoId: string
          todoTitle: string
          dueDate: string | null
          before: { dueDate: string | null }
      }
    | {
          op: 'set_milestone_due'
          milestoneId: string
          milestoneTitle: string
          dueDate: string | null
          before: { dueDate: string | null }
      }
    | { op: 'record_progress'; summary: string }

/** A feed card: made by a rule, by progress extraction after a conversation, or by reflection. */
export const suggestions = pgTable(
    'suggestions',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        goalId: text('goal_id').references(() => goals.id, { onDelete: 'set null' }),
        source: text('source').$type<SuggestionSource>().notNull(),
        kind: text('kind').notNull(),
        // Identifies "this occurrence" of a situation, so a dismissed card is not raised again.
        dedupeKey: text('dedupe_key').notNull(),
        title: text('title').notNull(),
        body: text('body').notNull(),
        // Numbers computed by the system; the card text may only use these.
        facts: jsonb('facts').$type<Record<string, unknown>>().notNull().default({}),
        basis: jsonb('basis').$type<SuggestionBasis>().notNull().default({}),
        actions: jsonb('actions').$type<SuggestionAction[]>(),
        // Suggested first message when the user opens a chat from the card.
        chatOpener: text('chat_opener'),
        status: text('status').$type<SuggestionStatus>().notNull().default('active'),
        dismissReason: text('dismiss_reason').$type<DismissReason>(),
        dismissNote: text('dismiss_note'),
        // Business time: when the card was raised (the daily cap counts these).
        raisedAt: timestamp('raised_at', { withTimezone: true }).notNull(),
        // Business time.
        snoozedUntil: timestamp('snoozed_until', { withTimezone: true }),
        // Extraction cards: the conversation the progress was inferred from.
        sourceSessionId: text('source_session_id'),
        // Business time.
        resolvedAt: timestamp('resolved_at', { withTimezone: true }),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [
        uniqueIndex('suggestions_user_dedupe_key_idx').on(t.userId, t.dedupeKey),
        index('suggestions_user_status_idx').on(t.userId, t.status),
        index('suggestions_user_raised_idx').on(t.userId, t.raisedAt),
    ],
)

export type Suggestion = typeof suggestions.$inferSelect
export type NewSuggestion = typeof suggestions.$inferInsert
