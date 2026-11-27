// Scoped by goalId; callers verify goal ownership first.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, max } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { milestones, type Milestone, type NewMilestone } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type MilestonePatch = Partial<Pick<Milestone, 'title' | 'dueDate' | 'status' | 'completedAt' | 'position'>>

export async function insert(values: Omit<NewMilestone, 'id'>, db: Db = pg): Promise<Milestone> {
    const [row] = await db
        .insert(milestones)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

export async function findById(goalId: string, id: string, db: Db = pg): Promise<Milestone | undefined> {
    const [row] = await db
        .select()
        .from(milestones)
        .where(and(eq(milestones.id, id), eq(milestones.goalId, goalId)))
        .limit(1)
    return row
}

export async function listByGoal(goalId: string, db: Db = pg): Promise<Milestone[]> {
    return db
        .select()
        .from(milestones)
        .where(eq(milestones.goalId, goalId))
        .orderBy(asc(milestones.position), asc(milestones.createdAt))
}

export async function update(
    goalId: string,
    id: string,
    patch: MilestonePatch,
    db: Db = pg,
): Promise<Milestone | undefined> {
    const [row] = await db
        .update(milestones)
        .set(patch)
        .where(and(eq(milestones.id, id), eq(milestones.goalId, goalId)))
        .returning()
    return row
}

export async function nextPosition(goalId: string, db: Db = pg): Promise<number> {
    const [row] = await db
        .select({ value: max(milestones.position) })
        .from(milestones)
        .where(eq(milestones.goalId, goalId))
    return (row?.value ?? -1) + 1
}

/** Sets position = index for each id in order. */
export async function setPositions(goalId: string, orderedIds: string[], db: Db = pg): Promise<void> {
    for (const [position, id] of orderedIds.entries()) {
        await db
            .update(milestones)
            .set({ position })
            .where(and(eq(milestones.id, id), eq(milestones.goalId, goalId)))
    }
}
