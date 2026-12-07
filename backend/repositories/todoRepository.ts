// Scoped by goalId; callers verify goal ownership first. Queries with ByUser in the name filter by the goal's owner.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, gte, inArray, isNull, lte, max, or, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { goals, todos, type NewTodo, type Todo, type TodoStatus } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type TodoPatch = Partial<
    Pick<Todo, 'title' | 'dueDate' | 'milestoneId' | 'status' | 'completedAt' | 'position'>
>

export async function insert(values: Omit<NewTodo, 'id'>, db: Db = pg): Promise<Todo> {
    const [row] = await db
        .insert(todos)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

export async function findById(goalId: string, id: string, db: Db = pg): Promise<Todo | undefined> {
    const [row] = await db
        .select()
        .from(todos)
        .where(and(eq(todos.id, id), eq(todos.goalId, goalId)))
        .limit(1)
    return row
}

export async function listByGoal(goalId: string, opts: { status?: TodoStatus } = {}, db: Db = pg): Promise<Todo[]> {
    const conditions = [eq(todos.goalId, goalId)]
    if (opts.status) conditions.push(eq(todos.status, opts.status))
    return db
        .select()
        .from(todos)
        .where(and(...conditions))
        .orderBy(asc(todos.position), asc(todos.createdAt))
}

/** listByGoal for several goals in one query; each goal's rows keep listByGoal's order. */
export async function listByGoalIds(
    goalIds: string[],
    opts: { status?: TodoStatus } = {},
    db: Db = pg,
): Promise<Todo[]> {
    if (goalIds.length === 0) return []
    const conditions = [inArray(todos.goalId, goalIds)]
    if (opts.status) conditions.push(eq(todos.status, opts.status))
    return db
        .select()
        .from(todos)
        .where(and(...conditions))
        .orderBy(asc(todos.position), asc(todos.createdAt))
}

export interface TodoWithGoal {
    todo: Todo
    goal: { id: string; title: string }
}

/**
 * Across the user's active goals: open todos due by `dueBy` (overdue included) or with no
 * due date, and todos completed since `completedSince`. Dated todos come first, soonest first.
 */
export async function listForWeekByUser(
    userId: string,
    opts: { dueBy: string; completedSince: Date },
    db: Db = pg,
): Promise<TodoWithGoal[]> {
    return db
        .select({ todo: todos, goal: { id: goals.id, title: goals.title } })
        .from(todos)
        .innerJoin(goals, eq(goals.id, todos.goalId))
        .where(
            and(
                eq(goals.userId, userId),
                eq(goals.lifecycle, 'active'),
                or(
                    and(eq(todos.status, 'open'), or(isNull(todos.dueDate), lte(todos.dueDate, opts.dueBy))),
                    and(eq(todos.status, 'done'), gte(todos.completedAt, opts.completedSince)),
                ),
            ),
        )
        .orderBy(sql`${todos.dueDate} asc nulls last`, asc(goals.title), asc(todos.position))
}

export async function update(goalId: string, id: string, patch: TodoPatch, db: Db = pg): Promise<Todo | undefined> {
    const [row] = await db
        .update(todos)
        .set(patch)
        .where(and(eq(todos.id, id), eq(todos.goalId, goalId)))
        .returning()
    return row
}

export async function nextPosition(goalId: string, db: Db = pg): Promise<number> {
    const [row] = await db
        .select({ value: max(todos.position) })
        .from(todos)
        .where(eq(todos.goalId, goalId))
    return (row?.value ?? -1) + 1
}

/** Sets position = index for each id in order. */
export async function setPositions(goalId: string, orderedIds: string[], db: Db = pg): Promise<void> {
    for (const [position, id] of orderedIds.entries()) {
        await db
            .update(todos)
            .set({ position })
            .where(and(eq(todos.id, id), eq(todos.goalId, goalId)))
    }
}
