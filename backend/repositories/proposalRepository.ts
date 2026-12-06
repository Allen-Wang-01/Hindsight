// Proposals carry user_id, so lookups filter by the owner directly.
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { goalProposals, type GoalProposal, type NewGoalProposal } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type ProposalPatch = Partial<
    Pick<GoalProposal, 'operations' | 'status' | 'resolvedAt' | 'resolvedVia'>
>

export async function insert(values: Omit<NewGoalProposal, 'id'>, db: Db = pg): Promise<GoalProposal> {
    const [row] = await db
        .insert(goalProposals)
        .values({ ...values, id: randomUUID() })
        .returning()
    if (!row) throw new Error('Insert returned no row')
    return row
}

export async function findById(userId: string, id: string, db: Db = pg): Promise<GoalProposal | undefined> {
    const [row] = await db
        .select()
        .from(goalProposals)
        .where(and(eq(goalProposals.id, id), eq(goalProposals.userId, userId)))
        .limit(1)
    return row
}

/** Locks the row until the transaction ends. */
export async function findByIdForUpdate(userId: string, id: string, db: Db): Promise<GoalProposal | undefined> {
    const [row] = await db
        .select()
        .from(goalProposals)
        .where(and(eq(goalProposals.id, id), eq(goalProposals.userId, userId)))
        .limit(1)
        .for('update')
    return row
}

/** The pending proposal a run already opened for a goal, if any. */
export async function findPendingForRun(
    goalId: string,
    runId: string,
    db: Db = pg,
): Promise<GoalProposal | undefined> {
    const [row] = await db
        .select()
        .from(goalProposals)
        .where(
            and(
                eq(goalProposals.goalId, goalId),
                eq(goalProposals.runId, runId),
                eq(goalProposals.status, 'pending'),
            ),
        )
        .limit(1)
    return row
}

/** Newest first. Includes pending rows past their expiry. */
export async function listByGoal(goalId: string, db: Db = pg): Promise<GoalProposal[]> {
    return db
        .select()
        .from(goalProposals)
        .where(eq(goalProposals.goalId, goalId))
        .orderBy(desc(goalProposals.proposedAt), desc(goalProposals.id))
}

/** Newest first. Includes pending rows past their expiry. */
export async function listPendingByUser(userId: string, db: Db = pg): Promise<GoalProposal[]> {
    return db
        .select()
        .from(goalProposals)
        .where(and(eq(goalProposals.userId, userId), eq(goalProposals.status, 'pending')))
        .orderBy(desc(goalProposals.proposedAt), desc(goalProposals.id))
}

/** A conversation's proposals, newest first. */
export async function listBySession(
    userId: string,
    sessionId: string,
    opts: { limit: number },
    db: Db = pg,
): Promise<GoalProposal[]> {
    return db
        .select()
        .from(goalProposals)
        .where(and(eq(goalProposals.userId, userId), eq(goalProposals.sessionId, sessionId)))
        .orderBy(desc(goalProposals.proposedAt), desc(goalProposals.id))
        .limit(opts.limit)
}

export async function listByIds(userId: string, ids: string[], db: Db = pg): Promise<GoalProposal[]> {
    if (ids.length === 0) return []
    return db
        .select()
        .from(goalProposals)
        .where(and(eq(goalProposals.userId, userId), inArray(goalProposals.id, ids)))
}

export async function update(id: string, patch: ProposalPatch, db: Db = pg): Promise<GoalProposal | undefined> {
    const [row] = await db.update(goalProposals).set(patch).where(eq(goalProposals.id, id)).returning()
    return row
}

/** Marks a goal's other pending proposals superseded. */
export async function supersedePending(
    goalId: string,
    exceptId: string,
    at: Date,
    db: Db = pg,
): Promise<void> {
    await db
        .update(goalProposals)
        .set({ status: 'superseded', resolvedAt: at })
        .where(
            and(
                eq(goalProposals.goalId, goalId),
                eq(goalProposals.status, 'pending'),
                ne(goalProposals.id, exceptId),
            ),
        )
}
