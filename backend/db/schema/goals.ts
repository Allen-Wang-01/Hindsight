import { date, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { users } from './users.js'

export const GOAL_TYPES = ['learning', 'project'] as const
export type GoalType = (typeof GOAL_TYPES)[number]

export const GOAL_LIFECYCLES = ['active', 'completed', 'archived'] as const
export type GoalLifecycle = (typeof GOAL_LIFECYCLES)[number]

export const MILESTONE_STATUSES = ['pending', 'done'] as const
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number]

export const TODO_STATUSES = ['open', 'done', 'dropped'] as const
export type TodoStatus = (typeof TODO_STATUSES)[number]

// Business timestamps (completed_at etc.) are written from now(); created_at/updated_at use real time.
const auditTimestamps = {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
        .notNull()
        .defaultNow()
        .$onUpdate(() => new Date()),
}

export const goals = pgTable(
    'goals',
    {
        id: text('id').primaryKey(),
        userId: text('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        type: text('type').$type<GoalType>().notNull(),
        title: text('title').notNull(),
        description: text('description'),
        motivation: text('motivation'),
        successCriteria: text('success_criteria'),
        baseline: text('baseline'),
        dueDate: date('due_date', { mode: 'string' }),
        lifecycle: text('lifecycle').$type<GoalLifecycle>().notNull().default('active'),
        typeData: jsonb('type_data').$type<Record<string, unknown>>().notNull().default({}),
        version: integer('version').notNull().default(1),
        // Rolling summary of the progress events whose summarized_at is set.
        progressSummary: text('progress_summary'),
        // Real time of the last memory upkeep pass; the goal needs another when updated_at is later.
        consolidatedAt: timestamp('consolidated_at', { withTimezone: true }),
        completedAt: timestamp('completed_at', { withTimezone: true }),
        archivedAt: timestamp('archived_at', { withTimezone: true }),
        // Exception: goals.created_at is business time, set from now() by goalService.
        ...auditTimestamps,
    },
    (t) => [index('goals_user_lifecycle_idx').on(t.userId, t.lifecycle)],
)

export const milestones = pgTable(
    'milestones',
    {
        id: text('id').primaryKey(),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        title: text('title').notNull(),
        dueDate: date('due_date', { mode: 'string' }),
        position: integer('position').notNull(),
        status: text('status').$type<MilestoneStatus>().notNull().default('pending'),
        completedAt: timestamp('completed_at', { withTimezone: true }),
        ...auditTimestamps,
    },
    (t) => [index('milestones_goal_position_idx').on(t.goalId, t.position)],
)

export const todos = pgTable(
    'todos',
    {
        id: text('id').primaryKey(),
        goalId: text('goal_id')
            .notNull()
            .references(() => goals.id, { onDelete: 'cascade' }),
        milestoneId: text('milestone_id').references(() => milestones.id, { onDelete: 'set null' }),
        title: text('title').notNull(),
        dueDate: date('due_date', { mode: 'string' }),
        position: integer('position').notNull(),
        status: text('status').$type<TodoStatus>().notNull().default('open'),
        completedAt: timestamp('completed_at', { withTimezone: true }),
        ...auditTimestamps,
    },
    (t) => [index('todos_goal_status_idx').on(t.goalId, t.status)],
)

export type Goal = typeof goals.$inferSelect
export type NewGoal = typeof goals.$inferInsert
export type Milestone = typeof milestones.$inferSelect
export type NewMilestone = typeof milestones.$inferInsert
export type Todo = typeof todos.$inferSelect
export type NewTodo = typeof todos.$inferInsert
