// Things remembered about the user across goals: written by the agent or the Memory page.
import { pg } from '../db/client.js'
import {
    USER_MEMORY_KINDS,
    type UserMemory,
    type UserMemoryChange,
    type UserMemoryKind,
    type UserMemoryValue,
} from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { toUtcDateString } from '../domain/dates.js'
import { now } from '../lib/clock.js'
import type { ActivityCursor } from '../repositories/activityRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import * as repo from '../repositories/userMemoryRepository.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import type { Source } from './goalMutation.js'
import { requireDate } from './validate.js'

export const MAX_VALID_MEMORIES = 50
export const MAX_CONTENT_LENGTH = 300
export const DEFAULT_CHANGES_LIMIT = 30
export const MAX_CHANGES_LIMIT = 100

// Display order: preferences, facts, then current context.
const KIND_ORDER: UserMemoryKind[] = ['preference', 'fact', 'context']

export interface WriteOptions {
    /** Set for agent writes; absent means the Memory page. */
    source?: Source
    db?: Db
}

export interface MemoryInput {
    kind: UserMemoryKind
    content: string
    validUntil?: string | null
}

export type MemoryPatch = Partial<MemoryInput>

export interface UpdateResult {
    memory: UserMemory
    /** The editable fields before the update. */
    before: UserMemoryValue
    /** False when the patch matched the current values and nothing was written. */
    changed: boolean
}

export interface PanelMemories {
    valid: UserMemory[]
    expired: UserMemory[]
    archived: UserMemory[]
    /** Titles of the conversations the memories came from. */
    sessionTitles: Map<string, string | null>
}

export interface UserMemoryChangePage {
    items: UserMemoryChange[]
    nextCursor: ActivityCursor | null
    sessionTitles: Map<string, string | null>
}

function today(): string {
    return toUtcDateString(now())
}

function sortByKind(rows: UserMemory[]): UserMemory[] {
    return [...rows].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
}

function isValidOn(m: Pick<UserMemory, 'status' | 'validUntil'>, day: string): boolean {
    return m.status === 'active' && (m.validUntil === null || m.validUntil >= day)
}

function valueOf(m: Pick<UserMemory, 'kind' | 'content' | 'validUntil'>): UserMemoryValue {
    return { kind: m.kind, content: m.content, validUntil: m.validUntil }
}

function requireKind(value: string): UserMemoryKind {
    if (!(USER_MEMORY_KINDS as readonly string[]).includes(value)) {
        throw new DomainValidationError('invalid_type', `Invalid memory kind: ${value}`)
    }
    return value as UserMemoryKind
}

function requireContent(value: string): string {
    const trimmed = value.trim()
    if (trimmed.length === 0) throw new DomainValidationError('invalid_content', 'content must not be empty')
    if (Array.from(trimmed).length > MAX_CONTENT_LENGTH) {
        throw new DomainValidationError(
            'content_too_long',
            `content must be at most ${MAX_CONTENT_LENGTH} characters`,
        )
    }
    return trimmed
}

/** A date not earlier than today, or null. */
function requireValidUntil(value: string | null, day: string): string | null {
    const date = requireDate(value)
    if (date !== null && date < day) {
        throw new DomainValidationError('invalid_date', `valid_until must not be before today (${day})`)
    }
    return date
}

async function requireRoom(userId: string, day: string, tx: Db): Promise<void> {
    const n = await repo.countValid(userId, day, tx)
    if (n >= MAX_VALID_MEMORIES) {
        throw new DomainValidationError(
            'memory_full',
            `Already ${MAX_VALID_MEMORIES} memories; merge or forget old ones first`,
        )
    }
}

async function lockUser(userId: string, tx: Db): Promise<void> {
    if (!(await repo.lockUser(userId, tx))) throw new NotFoundError('user', userId)
}

async function requireMemory(userId: string, memoryId: string, tx: Db): Promise<UserMemory> {
    const memory = await repo.findById(userId, memoryId, tx)
    if (!memory) throw new NotFoundError('user_memory', memoryId)
    return memory
}

function sessionIdsOf(rows: { sourceSessionId: string | null }[]): string[] {
    return [...new Set(rows.map((r) => r.sourceSessionId).filter((id): id is string => id !== null))]
}

function sourceColumns(source: Source | undefined) {
    return { sourceSessionId: source?.sessionId ?? null, sourceRunId: source?.runId ?? null }
}

/** Valid memories (active, not expired), grouped by kind, oldest first within a kind. */
export async function listActive(userId: string, db: Db = pg): Promise<UserMemory[]> {
    return sortByKind(await repo.listValid(userId, today(), db))
}

/** Every memory split into valid, expired and archived, each grouped by kind. */
export async function listForPanel(userId: string, db: Db = pg): Promise<PanelMemories> {
    const day = today()
    const rows = sortByKind(await repo.listByUser(userId, db))
    return {
        valid: rows.filter((m) => isValidOn(m, day)),
        expired: rows.filter((m) => m.status === 'active' && !isValidOn(m, day)),
        archived: rows.filter((m) => m.status === 'archived'),
        sessionTitles: await sessionRepo.listTitles(userId, sessionIdsOf(rows), db),
    }
}

export async function remember(userId: string, input: MemoryInput, opts: WriteOptions = {}): Promise<UserMemory> {
    const db = opts.db ?? pg
    const day = today()
    const kind = requireKind(input.kind)
    const content = requireContent(input.content)
    const validUntil = requireValidUntil(input.validUntil ?? null, day)
    return db.transaction(async (tx) => {
        await lockUser(userId, tx)
        await requireRoom(userId, day, tx)
        const memory = await repo.insert(
            {
                userId,
                kind,
                content,
                validUntil,
                source: opts.source ? 'chat' : 'panel',
                ...sourceColumns(opts.source),
            },
            tx,
        )
        await repo.insertChange(
            {
                userId,
                memoryId: memory.id,
                kind: 'create',
                oldValue: null,
                newValue: valueOf(memory),
                occurredAt: now(),
                ...sourceColumns(opts.source),
            },
            tx,
        )
        return memory
    })
}

/** Edits an active memory. Writes nothing when the patch changes nothing. */
export async function update(
    userId: string,
    memoryId: string,
    patch: MemoryPatch,
    opts: WriteOptions = {},
): Promise<UpdateResult> {
    const db = opts.db ?? pg
    const day = today()
    const next: Partial<UserMemoryValue> = {}
    if (patch.kind !== undefined) next.kind = requireKind(patch.kind)
    if (patch.content !== undefined) next.content = requireContent(patch.content)
    if (patch.validUntil !== undefined) next.validUntil = requireValidUntil(patch.validUntil, day)

    return db.transaction(async (tx) => {
        await lockUser(userId, tx)
        const memory = await requireMemory(userId, memoryId, tx)
        if (memory.status !== 'active') {
            throw new DomainValidationError('memory_not_active', 'Memory is archived; restore it first')
        }
        const before = valueOf(memory)
        const after = { ...before, ...next }
        if (JSON.stringify(before) === JSON.stringify(after)) return { memory, before, changed: false }

        // Extending an expired memory makes it count again.
        if (!isValidOn(memory, day) && isValidOn({ status: 'active', validUntil: after.validUntil }, day)) {
            await requireRoom(userId, day, tx)
        }
        const updated = await repo.update(userId, memoryId, after, tx)
        await repo.insertChange(
            {
                userId,
                memoryId,
                kind: 'update',
                oldValue: before,
                newValue: after,
                occurredAt: now(),
                ...sourceColumns(opts.source),
            },
            tx,
        )
        return { memory: updated, before, changed: true }
    })
}

/** The agent forgets a memory: kept as archived, so the user can restore it. */
export async function archive(userId: string, memoryId: string, opts: WriteOptions = {}): Promise<UserMemory> {
    const db = opts.db ?? pg
    return db.transaction(async (tx) => {
        await lockUser(userId, tx)
        const memory = await requireMemory(userId, memoryId, tx)
        if (memory.status !== 'active') {
            throw new DomainValidationError('memory_not_active', 'Memory is already archived')
        }
        const updated = await repo.update(userId, memoryId, { status: 'archived' }, tx)
        await repo.insertChange(
            {
                userId,
                memoryId,
                kind: 'archive',
                oldValue: valueOf(memory),
                newValue: null,
                occurredAt: now(),
                ...sourceColumns(opts.source),
            },
            tx,
        )
        return updated
    })
}

export async function restore(userId: string, memoryId: string, opts: WriteOptions = {}): Promise<UserMemory> {
    const db = opts.db ?? pg
    const day = today()
    return db.transaction(async (tx) => {
        await lockUser(userId, tx)
        const memory = await requireMemory(userId, memoryId, tx)
        if (memory.status === 'active') {
            throw new DomainValidationError('memory_already_active', 'Memory is not archived')
        }
        if (isValidOn({ status: 'active', validUntil: memory.validUntil }, day)) {
            await requireRoom(userId, day, tx)
        }
        const updated = await repo.update(userId, memoryId, { status: 'active' }, tx)
        await repo.insertChange(
            {
                userId,
                memoryId,
                kind: 'restore',
                oldValue: null,
                newValue: valueOf(memory),
                occurredAt: now(),
                ...sourceColumns(opts.source),
            },
            tx,
        )
        return updated
    })
}

/** The user deletes a memory: the row goes, and its history keeps no content. */
export async function deleteByUser(userId: string, memoryId: string, opts: { db?: Db } = {}): Promise<void> {
    const db = opts.db ?? pg
    await db.transaction(async (tx) => {
        await lockUser(userId, tx)
        await requireMemory(userId, memoryId, tx)
        await repo.deleteById(userId, memoryId, tx)
        await repo.clearChangeValues(userId, memoryId, tx)
        await repo.insertChange(
            {
                userId,
                memoryId,
                kind: 'delete',
                oldValue: null,
                newValue: null,
                occurredAt: now(),
                sourceSessionId: null,
                sourceRunId: null,
            },
            tx,
        )
    })
}

/** Changes newest first; limit defaults to 30 and is capped at 100. */
export async function listChanges(
    userId: string,
    opts: { limit?: number; cursor?: ActivityCursor } = {},
    db: Db = pg,
): Promise<UserMemoryChangePage> {
    const limit = Math.min(Math.max(opts.limit ?? DEFAULT_CHANGES_LIMIT, 1), MAX_CHANGES_LIMIT)
    const page = await repo.listChangesPage(userId, { limit, ...(opts.cursor ? { cursor: opts.cursor } : {}) }, db)
    const sessionTitles = await sessionRepo.listTitles(userId, sessionIdsOf(page.items), db)
    return { ...page, sessionTitles }
}
