// Moves every business time of one goal back by a number of days, as if that much time had passed.
// Used by scripts/shiftGoalTime.ts for manual testing of time-based rules.
import { eq, sql, type AnyColumn } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { blockers, goals, memoryChanges, milestones, progressEvents, todos } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export interface ShiftedRows {
    milestones: number
    todos: number
    progressEvents: number
    blockers: number
    memoryChanges: number
}

const shiftTime = (col: AnyColumn, days: number) => sql`${col} - make_interval(days => ${days}::int)`
const shiftDate = (col: AnyColumn, days: number) => sql`${col} - ${days}::int`

/** Shifts the goal and its child rows in one transaction and bumps the goal version so cached dossiers refresh. */
export async function shiftGoalTimes(goalId: string, days: number, db: Db = pg): Promise<ShiftedRows> {
    return db.transaction(async (tx) => {
        await tx
            .update(goals)
            .set({
                createdAt: shiftTime(goals.createdAt, days),
                dueDate: shiftDate(goals.dueDate, days),
                completedAt: shiftTime(goals.completedAt, days),
                archivedAt: shiftTime(goals.archivedAt, days),
                version: sql`${goals.version} + 1`,
            })
            .where(eq(goals.id, goalId))

        const [m, t, p, b, c] = await Promise.all([
            tx
                .update(milestones)
                .set({
                    dueDate: shiftDate(milestones.dueDate, days),
                    completedAt: shiftTime(milestones.completedAt, days),
                })
                .where(eq(milestones.goalId, goalId))
                .returning({ id: milestones.id }),
            tx
                .update(todos)
                .set({ dueDate: shiftDate(todos.dueDate, days), completedAt: shiftTime(todos.completedAt, days) })
                .where(eq(todos.goalId, goalId))
                .returning({ id: todos.id }),
            tx
                .update(progressEvents)
                .set({
                    occurredAt: shiftTime(progressEvents.occurredAt, days),
                    summarizedAt: shiftTime(progressEvents.summarizedAt, days),
                })
                .where(eq(progressEvents.goalId, goalId))
                .returning({ id: progressEvents.id }),
            tx
                .update(blockers)
                .set({
                    firstSeenAt: shiftTime(blockers.firstSeenAt, days),
                    lastSeenAt: shiftTime(blockers.lastSeenAt, days),
                    resolvedAt: shiftTime(blockers.resolvedAt, days),
                })
                .where(eq(blockers.goalId, goalId))
                .returning({ id: blockers.id }),
            tx
                .update(memoryChanges)
                .set({ occurredAt: shiftTime(memoryChanges.occurredAt, days) })
                .where(eq(memoryChanges.goalId, goalId))
                .returning({ id: memoryChanges.id }),
        ])
        return {
            milestones: m.length,
            todos: t.length,
            progressEvents: p.length,
            blockers: b.length,
            memoryChanges: c.length,
        }
    })
}
