// Scoped by goalId; callers verify goal ownership first.
import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { memoryChanges, type MemoryChange, type NewMemoryChange } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export async function insertMany(values: Omit<NewMemoryChange, 'id'>[], db: Db = pg): Promise<MemoryChange[]> {
    if (values.length === 0) return []
    return db
        .insert(memoryChanges)
        .values(values.map((v) => ({ ...v, id: randomUUID() })))
        .returning()
}

export async function listByGoal(goalId: string, opts: { limit: number }, db: Db = pg): Promise<MemoryChange[]> {
    return db
        .select()
        .from(memoryChanges)
        .where(eq(memoryChanges.goalId, goalId))
        .orderBy(desc(memoryChanges.occurredAt), desc(memoryChanges.id))
        .limit(opts.limit)
}
