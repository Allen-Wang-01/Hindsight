import { describe, expect, it, vi } from 'vitest'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { normalizeEmail, isUniqueViolation } = await import('../../repositories/userRepository.js')

describe('normalizeEmail', () => {
    it('trims and lowercases', () => {
        expect(normalizeEmail('  Demo.User@Example.COM ')).toBe('demo.user@example.com')
    })
})

describe('isUniqueViolation', () => {
    it('detects code 23505 on the error', () => {
        expect(isUniqueViolation({ code: '23505' })).toBe(true)
    })

    it('detects code 23505 on a wrapped cause', () => {
        expect(isUniqueViolation({ cause: { code: '23505' } })).toBe(true)
    })

    it('ignores other errors', () => {
        expect(isUniqueViolation({ code: '23503' })).toBe(false)
        expect(isUniqueViolation(new Error('boom'))).toBe(false)
        expect(isUniqueViolation(null)).toBe(false)
    })
})
