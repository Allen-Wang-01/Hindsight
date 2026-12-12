import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { goals, milestones, todos } from './goals.js'
import { users } from './users.js'

export const PROGRESS_EVENT_KINDS = ['progress', 'todo_done', 'milestone_done'] as const
export type ProgressEventKind = (typeof PROGRESS_EVENT_KINDS)[number]

export const BLOCKER_STATUSES = ['open', 'resolved'] as const
export type BlockerStatus = (typeof BLOCKER_STATUSES)[number]

export const progressEvents = pgTable(
    'progress_events',
    {
        id: text('id').primaryKey(),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        kind: text('kind').$type<ProgressEventKind>().notNull(),
        summary: text('summary').notNull(),
        details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
        todoId: text('todo_id').references(() => todos.id, { onDelete: 'set null' }),
        milestoneId: text('milestone_id').references(() => milestones.id, { onDelete: 'set null' }),
        occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
        sourceSessionId: text('source_session_id'),
        sourceRunId: text('source_run_id'),
        // Set when the event came from a feed card's "Do it".
        sourceSuggestionId: text('source_suggestion_id'),
        // When the event was folded into goals.progress_summary; null while it is listed on its own. Business time.
        summarizedAt: timestamp('summarized_at', { withTimezone: true }),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        index('progress_events_goal_occurred_idx').on(t.goalId, t.occurredAt.desc()),
        index('progress_events_user_occurred_idx').on(t.userId, t.occurredAt.desc()),
    ],
)

export const blockers = pgTable(
    'blockers',
    {
        id: text('id').primaryKey(),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        title: text('title').notNull(),
        description: text('description'),
        status: text('status').$type<BlockerStatus>().notNull().default('open'),
        occurrenceCount: integer('occurrence_count').notNull().default(1),
        firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
        lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
        resolvedAt: timestamp('resolved_at', { withTimezone: true }),
        sourceSessionId: text('source_session_id'),
        sourceRunId: text('source_run_id'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [index('blockers_goal_status_idx').on(t.goalId, t.status)],
)

export type ProgressEvent = typeof progressEvents.$inferSelect
export type NewProgressEvent = typeof progressEvents.$inferInsert
export type Blocker = typeof blockers.$inferSelect
export type NewBlocker = typeof blockers.$inferInsert
