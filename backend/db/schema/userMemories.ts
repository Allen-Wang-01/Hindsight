import { date, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { users } from './users.js'

export const USER_MEMORY_KINDS = ['fact', 'preference', 'context'] as const
export type UserMemoryKind = (typeof USER_MEMORY_KINDS)[number]

export const USER_MEMORY_STATUSES = ['active', 'archived'] as const
export type UserMemoryStatus = (typeof USER_MEMORY_STATUSES)[number]

export const USER_MEMORY_SOURCES = ['chat', 'panel'] as const
export type UserMemorySource = (typeof USER_MEMORY_SOURCES)[number]

export const USER_MEMORY_CHANGE_KINDS = ['create', 'update', 'archive', 'restore', 'delete'] as const
export type UserMemoryChangeKind = (typeof USER_MEMORY_CHANGE_KINDS)[number]

/** Snapshot of a memory's editable fields, stored in change history. */
export interface UserMemoryValue {
    kind: UserMemoryKind
    content: string
    validUntil: string | null
}

export const userMemories = pgTable(
    'user_memories',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        kind: text('kind').$type<UserMemoryKind>().notNull(),
        content: text('content').notNull(),
        validUntil: date('valid_until', { mode: 'string' }),
        status: text('status').$type<UserMemoryStatus>().notNull().default('active'),
        source: text('source').$type<UserMemorySource>().notNull(),
        sourceSessionId: text('source_session_id'),
        sourceRunId: text('source_run_id'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [index('user_memories_user_status_idx').on(t.userId, t.status)],
)

// memory_id has no foreign key: a memory deleted by the user leaves its (emptied) history behind.
export const userMemoryChanges = pgTable(
    'user_memory_changes',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        memoryId: text('memory_id').notNull(),
        kind: text('kind').$type<UserMemoryChangeKind>().notNull(),
        oldValue: jsonb('old_value').$type<UserMemoryValue>(),
        newValue: jsonb('new_value').$type<UserMemoryValue>(),
        // Business time.
        occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
        sourceSessionId: text('source_session_id'),
        sourceRunId: text('source_run_id'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        index('user_memory_changes_user_occurred_idx').on(t.userId, t.occurredAt.desc()),
        index('user_memory_changes_memory_idx').on(t.memoryId),
    ],
)

export type UserMemory = typeof userMemories.$inferSelect
export type NewUserMemory = typeof userMemories.$inferInsert
export type UserMemoryChange = typeof userMemoryChanges.$inferSelect
export type NewUserMemoryChange = typeof userMemoryChanges.$inferInsert
