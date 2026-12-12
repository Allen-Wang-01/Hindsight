import { index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { goals } from './goals.js'
import { users } from './users.js'

export const MEMORY_CHANGE_ENTITIES = ['goal', 'milestone', 'todo', 'blocker', 'progress_event'] as const
export type MemoryChangeEntity = (typeof MEMORY_CHANGE_ENTITIES)[number]

export const MEMORY_CHANGE_KINDS = ['create', 'update', 'correction', 'archive'] as const
export type MemoryChangeKind = (typeof MEMORY_CHANGE_KINDS)[number]

export const MEMORY_CHANGE_STATUSES = ['applied', 'pending', 'rejected'] as const
export type MemoryChangeStatus = (typeof MEMORY_CHANGE_STATUSES)[number]

export const memoryChanges = pgTable(
    'memory_changes',
    {
        id: text('id').primaryKey(),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        entity: text('entity').$type<MemoryChangeEntity>().notNull(),
        entityId: text('entity_id').notNull(),
        kind: text('kind').$type<MemoryChangeKind>().notNull(),
        field: text('field'),
        oldValue: jsonb('old_value'),
        newValue: jsonb('new_value'),
        status: text('status').$type<MemoryChangeStatus>().notNull().default('applied'),
        occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
        sourceSessionId: text('source_session_id'),
        sourceRunId: text('source_run_id'),
        // Set when the change came from a feed card's "Do it".
        sourceSuggestionId: text('source_suggestion_id'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index('memory_changes_goal_occurred_idx').on(t.goalId, t.occurredAt.desc())],
)

export type MemoryChange = typeof memoryChanges.$inferSelect
export type NewMemoryChange = typeof memoryChanges.$inferInsert
