// Shared write path for goal services: lock goal, apply changes, bump version, log memory changes.
import { pg } from '../db/client.js'
import type { Goal, MemoryChangeEntity, MemoryChangeKind } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { now } from '../lib/clock.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as changeRepo from '../repositories/memoryChangeRepository.js'
import { DomainValidationError, NotFoundError } from './errors.js'

export interface Source {
    sessionId?: string
    runId?: string
    /** The feed card whose "Do it" made the write. */
    suggestionId?: string
}

export interface MutationOptions {
    source?: Source
    db?: Db
    /** The change fixes a wrong value: update changes are logged as corrections. */
    correction?: boolean
}

export interface ChangeDraft {
    entity: MemoryChangeEntity
    entityId: string
    kind: MemoryChangeKind
    field?: string
    oldValue?: unknown
    newValue?: unknown
}

export interface MutationContext {
    tx: Db
    goal: Goal
    at: Date
}

export interface MutationResult<T> {
    result: T
    /** Goal version after the mutation (unchanged if nothing changed). */
    version: number
}

export interface MutationOutcome<T> {
    result: T
    changes: ChangeDraft[]
    /** Bump the version even without change rows (e.g. a progress event was written). */
    touched?: boolean
}

/**
 * Runs fn in a transaction with the goal locked. If fn reports changes (or touched),
 * bumps the version and writes one memory_changes row per change.
 */
export async function mutateGoal<T>(
    userId: string,
    goalId: string,
    opts: MutationOptions & { allowInactive?: boolean },
    fn: (ctx: MutationContext) => Promise<MutationOutcome<T>>,
): Promise<MutationResult<T>> {
    const db = opts.db ?? pg
    return db.transaction(async (tx) => {
        const goal = await goalRepo.findByIdForUpdate(userId, goalId, tx)
        if (!goal) throw new NotFoundError('goal', goalId)
        if (!opts.allowInactive && goal.lifecycle !== 'active') {
            throw new DomainValidationError('goal_not_active', `Goal is ${goal.lifecycle}`)
        }

        const at = now()
        const { result, changes, touched } = await fn({ tx, goal, at })
        if (changes.length === 0 && !touched) return { result, version: goal.version }

        const version = await goalRepo.bumpVersion(goal.id, tx)
        await changeRepo.insertMany(
            changes.map((c) => ({
                goalId: goal.id,
                userId,
                entity: c.entity,
                entityId: c.entityId,
                kind: opts.correction && c.kind === 'update' ? 'correction' : c.kind,
                field: c.field ?? null,
                oldValue: c.oldValue ?? null,
                newValue: c.newValue ?? null,
                occurredAt: at,
                sourceSessionId: opts.source?.sessionId ?? null,
                sourceRunId: opts.source?.runId ?? null,
                sourceSuggestionId: opts.source?.suggestionId ?? null,
            })),
            tx,
        )
        return { result, version }
    })
}

export function sourceColumns(source: Source | undefined) {
    return { sourceSessionId: source?.sessionId ?? null, sourceRunId: source?.runId ?? null }
}

/** One update change per field whose value actually differs. */
export function diffFields<T extends object>(
    entity: MemoryChangeEntity,
    entityId: string,
    before: T,
    patch: Partial<T>,
): ChangeDraft[] {
    const changes: ChangeDraft[] = []
    for (const key of Object.keys(patch) as (keyof T & string)[]) {
        const oldValue = before[key]
        const newValue = patch[key]
        if (newValue === undefined) continue
        if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue
        changes.push({ entity, entityId, kind: 'update', field: key, oldValue, newValue })
    }
    return changes
}

/** Keeps only the keys that diffFields reported as changed. */
export function changedPatch<T extends object>(patch: Partial<T>, changes: ChangeDraft[]): Partial<T> {
    const fields = new Set(changes.map((c) => c.field))
    return Object.fromEntries(Object.entries(patch).filter(([k]) => fields.has(k))) as Partial<T>
}
