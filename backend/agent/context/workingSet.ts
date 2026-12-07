// Working set: dossiers loaded in this conversation, refreshed by version before each run.
import { pg } from '../../db/client.js'
import type { WorkingSetEntry } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import { getDossier, getDossierVersion } from '../../services/dossierService.js'
import { NotFoundError } from '../../services/errors.js'
import { renderDossier } from '../dossierRender.js'

export const WORKING_SET_LIMIT = 5

export interface RefreshResult {
    entries: WorkingSetEntry[]
    /** Goals re-rendered because their version changed. */
    refreshed: string[]
    /** Goals removed because they no longer resolve. */
    dropped: string[]
}

/** Re-renders entries whose goal version moved on. Order is kept: refreshing is not a use. */
export async function refreshWorkingSet(
    userId: string,
    entries: WorkingSetEntry[],
    db: Db = pg,
): Promise<RefreshResult> {
    const results = await Promise.all(
        entries.map(async (entry): Promise<{ entry: WorkingSetEntry; refreshed: boolean } | null> => {
            try {
                const version = await getDossierVersion(userId, entry.goalId, db)
                if (version === entry.version) return { entry, refreshed: false }
                const dossier = await getDossier(userId, entry.goalId, db)
                return {
                    entry: { goalId: entry.goalId, version: dossier.version, rendered: renderDossier(dossier) },
                    refreshed: true,
                }
            } catch (err) {
                if (!(err instanceof NotFoundError)) throw err
                return null
            }
        }),
    )

    return {
        entries: results.flatMap((r) => (r ? [r.entry] : [])),
        refreshed: results.flatMap((r) => (r?.refreshed ? [r.entry.goalId] : [])),
        dropped: entries.filter((_, i) => results[i] === null).map((e) => e.goalId),
    }
}

/** Puts the entry last (most recently used), replacing any older copy, and evicts from the front. */
export function addToWorkingSet(
    entries: WorkingSetEntry[],
    entry: WorkingSetEntry,
    limit = WORKING_SET_LIMIT,
): { entries: WorkingSetEntry[]; evicted: string[] } {
    const next = [...entries.filter((e) => e.goalId !== entry.goalId), entry]
    const overflow = Math.max(0, next.length - limit)
    return { entries: next.slice(overflow), evicted: next.slice(0, overflow).map((e) => e.goalId) }
}

export function renderWorkingSet(entries: WorkingSetEntry[]): string {
    if (entries.length === 0) {
        return 'Working set: empty. No goal dossiers are loaded in this conversation yet.'
    }
    const header =
        'Working set: the CURRENT version of every goal dossier loaded in this conversation. ' +
        'Where an older tool result in the history disagrees, this is the truth.'
    return [header, ...entries.map((e) => e.rendered)].join('\n\n')
}
