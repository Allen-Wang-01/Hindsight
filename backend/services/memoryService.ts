// What the agent remembers about a goal: the dossier text it reads, its proposals and the change history.
import { renderDossier } from '../agent/dossierRender.js'
import { pg } from '../db/client.js'
import type { GoalProposal, MemoryChange } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import type { ActivityCursor } from '../repositories/activityRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as changeRepo from '../repositories/memoryChangeRepository.js'
import * as proposalRepo from '../repositories/proposalRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { getDossier } from './dossierService.js'
import { NotFoundError } from './errors.js'

export const DEFAULT_CHANGES_LIMIT = 30
export const MAX_CHANGES_LIMIT = 100

export interface GoalMemory {
    version: number
    /** Exactly what the agent sees when it reads the dossier. */
    rendered: string
    /** Newest first, every status. */
    proposals: GoalProposal[]
    sessionTitles: Map<string, string | null>
}

export interface MemoryChangePage {
    items: MemoryChange[]
    nextCursor: ActivityCursor | null
    sessionTitles: Map<string, string | null>
}

function sessionIdsOf(rows: { sessionId?: string | null; sourceSessionId?: string | null }[]): string[] {
    const ids = rows.map((r) => r.sessionId ?? r.sourceSessionId ?? null).filter((id): id is string => id !== null)
    return [...new Set(ids)]
}

export async function getGoalMemory(userId: string, goalId: string, db: Db = pg): Promise<GoalMemory> {
    const dossier = await getDossier(userId, goalId, db)
    const proposals = await proposalRepo.listByGoal(goalId, db)
    const sessionTitles = await sessionRepo.listTitles(userId, sessionIdsOf(proposals), db)
    return { version: dossier.version, rendered: renderDossier(dossier), proposals, sessionTitles }
}

export async function listMemoryChanges(
    userId: string,
    goalId: string,
    opts: { limit?: number; cursor?: ActivityCursor } = {},
    db: Db = pg,
): Promise<MemoryChangePage> {
    const goal = await goalRepo.findById(userId, goalId, db)
    if (!goal) throw new NotFoundError('goal', goalId)
    const limit = Math.min(Math.max(opts.limit ?? DEFAULT_CHANGES_LIMIT, 1), MAX_CHANGES_LIMIT)
    const page = await changeRepo.listPageByGoal(goal.id, { limit, ...(opts.cursor ? { cursor: opts.cursor } : {}) }, db)
    const sessionTitles = await sessionRepo.listTitles(userId, sessionIdsOf(page.items), db)
    return { ...page, sessionTitles }
}
