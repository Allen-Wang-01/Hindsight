import { index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { goals } from './goals.js'
import { users } from './users.js'

// `expired` is not stored: a pending proposal past expires_at reads as expired.
export const PROPOSAL_STATUSES = ['pending', 'applied', 'rejected', 'superseded', 'stale'] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]

export const PROPOSAL_RESOLUTIONS = ['card', 'chat'] as const
export type ProposalResolution = (typeof PROPOSAL_RESOLUTIONS)[number]

/** Goal fields whose change needs confirmation. */
export interface ProposalGoalFields {
    title?: string
    successCriteria?: string | null
    dueDate?: string | null
}

/** One change in a proposal. `before` holds the values when it was proposed; `correction` fixes a wrong value. */
export type ProposalOperation =
    | { op: 'update_goal'; fields: ProposalGoalFields; before: ProposalGoalFields; correction?: boolean }
    | { op: 'complete_goal' }
    | { op: 'archive_goal' }
    | {
          op: 'update_milestone'
          milestoneId: string
          milestoneTitle: string
          fields: { dueDate: string | null }
          before: { dueDate: string | null }
          correction?: boolean
      }

export const goalProposals = pgTable(
    'goal_proposals',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        sessionId: text('session_id'),
        runId: text('run_id'),
        operations: jsonb('operations').$type<ProposalOperation[]>().notNull(),
        status: text('status').$type<ProposalStatus>().notNull().default('pending'),
        // Business time.
        proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull(),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
        resolvedAt: timestamp('resolved_at', { withTimezone: true }),
        resolvedVia: text('resolved_via').$type<ProposalResolution>(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdate(() => new Date()),
    },
    (t) => [
        index('goal_proposals_goal_status_idx').on(t.goalId, t.status),
        index('goal_proposals_user_status_idx').on(t.userId, t.status),
    ],
)

export type GoalProposal = typeof goalProposals.$inferSelect
export type NewGoalProposal = typeof goalProposals.$inferInsert
