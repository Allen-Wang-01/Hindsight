import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const service = await import('../../services/userMemoryService.js')
const repo = await import('../../repositories/userMemoryRepository.js')
const { DomainValidationError, NotFoundError } = await import('../../services/errors.js')

const NOW = new Date('2026-12-07T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000

let t: TestDb
let user: User
let clock: Date

beforeAll(async () => {
    t = await createTestDb()
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
    clock = NOW
    setClockForTests(() => clock)
})

afterEach(() => {
    resetClock()
})

const fromChat = () => ({ source: { sessionId: 's1', runId: 'r1' }, db: t.db })
const fromPanel = () => ({ db: t.db })

/** Moves the business clock one second, so changes get distinct occurred_at. */
function tick() {
    clock = new Date(clock.getTime() + 1000)
}

async function changes() {
    const { items } = await service.listChanges(user.id, { limit: 50 }, t.db)
    return items
}

async function expectDomainError(p: Promise<unknown>, code: string) {
    await expect(p).rejects.toBeInstanceOf(DomainValidationError)
    await p.catch((e: InstanceType<typeof DomainValidationError>) => expect(e.code).toBe(code))
}

describe('remember', () => {
    it('saves a trimmed memory with its source and logs a create', async () => {
        const m = await service.remember(
            user.id,
            { kind: 'preference', content: '  Studies best in the morning  ' },
            fromChat(),
        )
        expect(m).toMatchObject({
            kind: 'preference',
            content: 'Studies best in the morning',
            validUntil: null,
            status: 'active',
            source: 'chat',
            sourceSessionId: 's1',
            sourceRunId: 'r1',
        })
        const [c] = await changes()
        expect(c).toMatchObject({
            memoryId: m.id,
            kind: 'create',
            oldValue: null,
            newValue: { kind: 'preference', content: 'Studies best in the morning', validUntil: null },
            sourceSessionId: 's1',
        })
    })

    it('marks panel writes with no source', async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: 'Has a 2-year-old' }, fromPanel())
        expect(m).toMatchObject({ source: 'panel', sourceSessionId: null, sourceRunId: null })
        const [c] = await changes()
        expect(c?.sourceSessionId).toBeNull()
    })

    it('rejects empty, too long, unknown kind and past dates', async () => {
        await expectDomainError(service.remember(user.id, { kind: 'fact', content: '   ' }, fromPanel()), 'invalid_content')
        await expectDomainError(
            service.remember(user.id, { kind: 'fact', content: 'x'.repeat(301) }, fromPanel()),
            'content_too_long',
        )
        await expectDomainError(
            service.remember(user.id, { kind: 'mood' as never, content: 'ok' }, fromPanel()),
            'invalid_type',
        )
        await expectDomainError(
            service.remember(user.id, { kind: 'context', content: 'Traveling', validUntil: '2026-12-06' }, fromPanel()),
            'invalid_date',
        )
        await expectDomainError(
            service.remember(user.id, { kind: 'context', content: 'Traveling', validUntil: '2026-02-30' }, fromPanel()),
            'invalid_date',
        )
        expect(await changes()).toHaveLength(0)
    })

    it('counts characters, not UTF-16 units', async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: '😀'.repeat(300) }, fromPanel())
        expect(Array.from(m.content)).toHaveLength(300)
    })

    it('accepts today as valid_until', async () => {
        const m = await service.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-07' },
            fromPanel(),
        )
        expect(m.validUntil).toBe('2026-12-07')
    })

    it('stops at the limit of valid memories; expired and archived ones do not count', async () => {
        for (let i = 0; i < service.MAX_VALID_MEMORIES - 2; i++) {
            await service.remember(user.id, { kind: 'fact', content: `fact ${i}` }, fromPanel())
        }
        const expiring = await service.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-08' },
            fromPanel(),
        )
        const forgotten = await service.remember(user.id, { kind: 'fact', content: 'old' }, fromPanel())
        await expectDomainError(service.remember(user.id, { kind: 'fact', content: 'one more' }, fromPanel()), 'memory_full')

        await service.archive(user.id, forgotten.id, fromChat())
        await service.remember(user.id, { kind: 'fact', content: 'one more' }, fromPanel())

        clock = new Date(NOW.getTime() + 2 * DAY)
        expect((await service.listActive(user.id, t.db)).some((m) => m.id === expiring.id)).toBe(false)
        await service.remember(user.id, { kind: 'fact', content: 'after expiry' }, fromPanel())
        await expectDomainError(service.remember(user.id, { kind: 'fact', content: 'full again' }, fromPanel()), 'memory_full')
    })

    it('throws NotFoundError for an unknown user', async () => {
        await expect(
            service.remember('nobody', { kind: 'fact', content: 'x' }, fromPanel()),
        ).rejects.toBeInstanceOf(NotFoundError)
    })
})

describe('listActive and listForPanel', () => {
    it('lists valid memories by kind, then oldest first', async () => {
        const f1 = await service.remember(user.id, { kind: 'fact', content: 'f1' }, fromPanel())
        const c1 = await service.remember(
            user.id,
            { kind: 'context', content: 'c1', validUntil: '2026-12-20' },
            fromPanel(),
        )
        const p1 = await service.remember(user.id, { kind: 'preference', content: 'p1' }, fromPanel())
        const f2 = await service.remember(user.id, { kind: 'fact', content: 'f2' }, fromPanel())
        const ids = (await service.listActive(user.id, t.db)).map((m) => m.id)
        expect(ids).toEqual([p1.id, f1.id, f2.id, c1.id])
    })

    it('splits valid, expired and archived for the panel', async () => {
        const kept = await service.remember(user.id, { kind: 'fact', content: 'kept' }, fromPanel())
        const expiring = await service.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-08' },
            fromPanel(),
        )
        const gone = await service.remember(user.id, { kind: 'preference', content: 'gone' }, fromPanel())
        await service.archive(user.id, gone.id, fromChat())
        clock = new Date(NOW.getTime() + 2 * DAY)

        const panel = await service.listForPanel(user.id, t.db)
        expect(panel.valid.map((m) => m.id)).toEqual([kept.id])
        expect(panel.expired.map((m) => m.id)).toEqual([expiring.id])
        expect(panel.archived.map((m) => m.id)).toEqual([gone.id])
    })

    it("never lists another user's memories", async () => {
        const other = await insertTestUser(t.db)
        await service.remember(other.id, { kind: 'fact', content: 'theirs' }, fromPanel())
        expect(await service.listActive(user.id, t.db)).toHaveLength(0)
        expect(await changes()).toHaveLength(0)
    })
})

describe('update', () => {
    it('changes fields and logs old and new values', async () => {
        const m = await service.remember(user.id, { kind: 'preference', content: 'Mornings' }, fromChat())
        tick()
        const updated = await service.update(user.id, m.id, { content: 'Evenings' }, fromPanel())
        expect(updated.memory.content).toBe('Evenings')
        expect(updated.changed).toBe(true)
        expect(updated.before.content).toBe('Mornings')
        const [c] = await changes()
        expect(c).toMatchObject({
            kind: 'update',
            oldValue: { kind: 'preference', content: 'Mornings', validUntil: null },
            newValue: { kind: 'preference', content: 'Evenings', validUntil: null },
            sourceSessionId: null,
        })
    })

    it('logs nothing when the patch changes nothing', async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: 'Same' }, fromPanel())
        const result = await service.update(user.id, m.id, { content: ' Same ', kind: 'fact' }, fromPanel())
        expect(result.changed).toBe(false)
        expect(await changes()).toHaveLength(1)
    })

    it('clears valid_until with null', async () => {
        const m = await service.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-20' },
            fromPanel(),
        )
        const updated = await service.update(user.id, m.id, { validUntil: null }, fromPanel())
        expect(updated.memory.validUntil).toBeNull()
    })

    it('rejects archived memories, unknown ids and bad input', async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: 'x' }, fromPanel())
        await expectDomainError(service.update(user.id, m.id, { content: '' }, fromPanel()), 'invalid_content')
        await expectDomainError(
            service.update(user.id, m.id, { validUntil: '2026-01-01' }, fromPanel()),
            'invalid_date',
        )
        await expect(service.update(user.id, 'missing', { content: 'y' }, fromPanel())).rejects.toBeInstanceOf(
            NotFoundError,
        )
        const other = await insertTestUser(t.db)
        await expect(service.update(other.id, m.id, { content: 'y' }, fromPanel())).rejects.toBeInstanceOf(
            NotFoundError,
        )
        await service.archive(user.id, m.id, fromChat())
        await expectDomainError(service.update(user.id, m.id, { content: 'y' }, fromPanel()), 'memory_not_active')
    })

    it('checks the limit when extending an expired memory', async () => {
        const expiring = await service.remember(
            user.id,
            { kind: 'context', content: 'Traveling', validUntil: '2026-12-07' },
            fromPanel(),
        )
        clock = new Date(NOW.getTime() + DAY)
        for (let i = 0; i < service.MAX_VALID_MEMORIES; i++) {
            await service.remember(user.id, { kind: 'fact', content: `fact ${i}` }, fromPanel())
        }
        await expectDomainError(
            service.update(user.id, expiring.id, { validUntil: '2026-12-31' }, fromPanel()),
            'memory_full',
        )
        // Editing the text of a still-expired memory is fine.
        await service.update(user.id, expiring.id, { content: 'Was traveling' }, fromPanel())
    })
})

describe('archive and restore', () => {
    it('archives with the old value kept, and restores it', async () => {
        const m = await service.remember(user.id, { kind: 'preference', content: 'Mornings' }, fromChat())
        tick()
        const archived = await service.archive(user.id, m.id, fromChat())
        expect(archived.status).toBe('archived')
        await expectDomainError(service.archive(user.id, m.id, fromChat()), 'memory_not_active')

        tick()
        const restored = await service.restore(user.id, m.id, fromPanel())
        expect(restored.status).toBe('active')
        await expectDomainError(service.restore(user.id, m.id, fromPanel()), 'memory_already_active')

        const [r, a] = await changes()
        expect(a).toMatchObject({
            kind: 'archive',
            oldValue: { kind: 'preference', content: 'Mornings', validUntil: null },
            newValue: null,
            sourceRunId: 'r1',
        })
        expect(r).toMatchObject({ kind: 'restore', newValue: { content: 'Mornings' }, sourceSessionId: null })
    })

    it('checks the limit on restore', async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: 'old' }, fromPanel())
        await service.archive(user.id, m.id, fromChat())
        for (let i = 0; i < service.MAX_VALID_MEMORIES; i++) {
            await service.remember(user.id, { kind: 'fact', content: `fact ${i}` }, fromPanel())
        }
        await expectDomainError(service.restore(user.id, m.id, fromPanel()), 'memory_full')
    })
})

describe('deleteByUser', () => {
    it('removes the row and empties its history', async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: 'Secret' }, fromChat())
        tick()
        await service.update(user.id, m.id, { content: 'Still secret' }, fromChat())
        tick()
        await service.archive(user.id, m.id, fromChat())
        const other = await service.remember(user.id, { kind: 'fact', content: 'Other' }, fromPanel())

        tick()
        await service.deleteByUser(user.id, m.id, { db: t.db })

        expect(await repo.findById(user.id, m.id, t.db)).toBeUndefined()
        const all = await changes()
        const ofDeleted = all.filter((c) => c.memoryId === m.id)
        expect(ofDeleted.map((c) => c.kind)).toEqual(['delete', 'archive', 'update', 'create'])
        for (const c of ofDeleted) {
            expect(c.oldValue).toBeNull()
            expect(c.newValue).toBeNull()
        }
        expect(all.find((c) => c.memoryId === other.id)?.newValue).toMatchObject({ content: 'Other' })
    })

    it("cannot delete another user's memory", async () => {
        const m = await service.remember(user.id, { kind: 'fact', content: 'Mine' }, fromPanel())
        const other = await insertTestUser(t.db)
        await expect(service.deleteByUser(other.id, m.id, { db: t.db })).rejects.toBeInstanceOf(NotFoundError)
        expect(await repo.findById(user.id, m.id, t.db)).toBeDefined()
    })
})

describe('listChanges', () => {
    it('pages newest first with a cursor', async () => {
        for (let i = 0; i < 5; i++) {
            clock = new Date(NOW.getTime() + i * 1000)
            await service.remember(user.id, { kind: 'fact', content: `f${i}` }, fromPanel())
        }
        const first = await service.listChanges(user.id, { limit: 3 }, t.db)
        expect(first.items.map((c) => c.newValue?.content)).toEqual(['f4', 'f3', 'f2'])
        expect(first.nextCursor).not.toBeNull()
        const second = await service.listChanges(user.id, { limit: 3, cursor: first.nextCursor! }, t.db)
        expect(second.items.map((c) => c.newValue?.content)).toEqual(['f1', 'f0'])
        expect(second.nextCursor).toBeNull()
    })
})
