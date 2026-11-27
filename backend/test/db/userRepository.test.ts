import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../helpers/testDb.js'

// Guard: a call that forgets to pass `db` hits this empty mock, never the shared database.
vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const repo = await import('../../repositories/userRepository.js')

let t: TestDb

beforeAll(async () => {
    t = await createTestDb()
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
})

const input = { username: ' demo ', email: '  Demo.User@Example.COM ', passwordHash: 'hash' }

describe('userRepository (PGlite)', () => {
    it('stores a trimmed username and normalized email', async () => {
        const user = await repo.create(input, t.db)
        expect(user.username).toBe('demo')
        expect(user.email).toBe('demo.user@example.com')
        expect(user.refreshTokenHash).toBeNull()
    })

    it('finds a user by email regardless of case and whitespace', async () => {
        const user = await repo.create(input, t.db)
        const found = await repo.findByEmail(' DEMO.user@example.com ', t.db)
        expect(found?.id).toBe(user.id)
        expect(await repo.findById(user.id, t.db)).toMatchObject({ id: user.id })
    })

    it('throws UserConflictError on a duplicate email or username', async () => {
        await repo.create(input, t.db)
        await expect(
            repo.create({ ...input, username: 'other' }, t.db),
        ).rejects.toBeInstanceOf(repo.UserConflictError)
        await expect(
            repo.create({ ...input, email: 'other@example.com' }, t.db),
        ).rejects.toBeInstanceOf(repo.UserConflictError)
    })

    it('reports existence by email or username', async () => {
        await repo.create(input, t.db)
        expect(await repo.existsByEmailOrUsername('DEMO.USER@example.com', 'x', t.db)).toBe(true)
        expect(await repo.existsByEmailOrUsername('x@example.com', ' demo ', t.db)).toBe(true)
        expect(await repo.existsByEmailOrUsername('x@example.com', 'x', t.db)).toBe(false)
    })

    it('sets, rotates and clears the refresh token hash', async () => {
        const user = await repo.create(input, t.db)
        await repo.setRefreshTokenHash(user.id, 'h1', t.db)
        await repo.setRefreshTokenHash(user.id, 'h2', t.db)
        expect((await repo.findById(user.id, t.db))?.refreshTokenHash).toBe('h2')

        // A stale hash clears nothing.
        await repo.clearRefreshTokenByHash('h1', t.db)
        expect((await repo.findById(user.id, t.db))?.refreshTokenHash).toBe('h2')

        await repo.clearRefreshTokenByHash('h2', t.db)
        expect((await repo.findById(user.id, t.db))?.refreshTokenHash).toBeNull()
    })
})
