// Goal notes and their versions. Scoped by goalId; callers verify goal ownership first.
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { goalNotes, goalNoteVersions, type GoalNotes } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export async function findByGoal(goalId: string, db: Db = pg): Promise<GoalNotes | undefined> {
    const [row] = await db.select().from(goalNotes).where(eq(goalNotes.goalId, goalId)).limit(1)
    return row
}

export interface SaveNotes {
    goalId: string
    content: string
    version: number
    at: Date
    sourceSessionId: string | null
    sourceRunId: string | null
}

/** Writes the current notes and records the same content as a version. */
export async function save(values: SaveNotes, db: Db = pg): Promise<GoalNotes> {
    const { goalId, content, version, at, sourceSessionId, sourceRunId } = values
    const current = { content, version, updatedAt: at, sourceSessionId, sourceRunId }
    const [[row]] = await Promise.all([
        db
            .insert(goalNotes)
            .values({ goalId, ...current })
            .onConflictDoUpdate({ target: goalNotes.goalId, set: current })
            .returning(),
        db.insert(goalNoteVersions).values({
            id: randomUUID(),
            goalId,
            version,
            content,
            sourceSessionId,
            sourceRunId,
            createdAt: at,
        }),
    ])
    if (!row) throw new Error('Notes save returned no row')
    return row
}

/** findByGoal for several goals in one query; goals without notes are absent. */
export async function listByGoalIds(goalIds: string[], db: Db = pg): Promise<GoalNotes[]> {
    if (goalIds.length === 0) return []
    return db.select().from(goalNotes).where(inArray(goalNotes.goalId, goalIds))
}
