import { index, pgTable, text, timestamp, uniqueIndex, vector } from 'drizzle-orm/pg-core'
import { sessions } from './conversations.js'
import { goals } from './goals.js'
import { users } from './users.js'

export const EVIDENCE_KINDS = ['session_summary', 'progress_event'] as const
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]

/** Must match the embedding model in lib/embeddings.js. */
export const EMBEDDING_DIMENSIONS = 1536

/** Searchable history: one embedded text per source row, overwritten when the source changes. */
export const evidenceEmbeddings = pgTable(
    'evidence_embeddings',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        kind: text('kind').$type<EvidenceKind>().notNull(),
        // The session id for a session summary, the event id for a progress event.
        sourceId: text('source_id').notNull(),
        goalId: text('goal_id').references(() => goals.id, { onDelete: 'cascade' }),
        sessionId: text('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
        content: text('content').notNull(),
        embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
        // Business time of the source.
        occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [
        uniqueIndex('evidence_embeddings_kind_source_idx').on(t.kind, t.sourceId),
        index('evidence_embeddings_user_idx').on(t.userId),
    ],
)

export type EvidenceEmbedding = typeof evidenceEmbeddings.$inferSelect
export type NewEvidenceEmbedding = typeof evidenceEmbeddings.$inferInsert
