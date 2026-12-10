import { index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { goals } from './goals.js'

/** The current notes of a goal: free Markdown the agent maintains. No row means no notes yet (version 0). */
export const goalNotes = pgTable('goal_notes', {
    goalId: text('goal_id')
        .primaryKey()
        .references(() => goals.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    version: integer('version').notNull(),
    // Business time of the last save.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    sourceSessionId: text('source_session_id'),
    sourceRunId: text('source_run_id'),
})

/** Every saved version of a goal's notes, the current one included. */
export const goalNoteVersions = pgTable(
    'goal_note_versions',
    {
        id: text('id').primaryKey(),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        version: integer('version').notNull(),
        content: text('content').notNull(),
        sourceSessionId: text('source_session_id'),
        sourceRunId: text('source_run_id'),
        // Business time.
        createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
        uniqueIndex('goal_note_versions_goal_version_idx').on(t.goalId, t.version),
        index('goal_note_versions_goal_created_idx').on(t.goalId, t.createdAt.desc()),
    ],
)

export type GoalNotes = typeof goalNotes.$inferSelect
export type GoalNoteVersion = typeof goalNoteVersions.$inferSelect
