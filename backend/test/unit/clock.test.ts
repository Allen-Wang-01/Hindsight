import { afterEach, describe, expect, it } from 'vitest'
import { now, resetClock, setClockForTests } from '../../lib/clock.js'

describe('clock', () => {
    afterEach(() => {
        resetClock()
    })

    it('returns real time by default', () => {
        const before = Date.now()
        const t = now().getTime()
        const after = Date.now()
        expect(t).toBeGreaterThanOrEqual(before)
        expect(t).toBeLessThanOrEqual(after)
    })

    it('uses the override set for tests', () => {
        const fixed = new Date('2026-01-15T09:00:00Z')
        setClockForTests(() => fixed)
        expect(now().toISOString()).toBe('2026-01-15T09:00:00.000Z')
    })

    it('restores real time after reset', () => {
        setClockForTests(() => new Date('2000-01-01T00:00:00Z'))
        resetClock()
        expect(Math.abs(now().getTime() - Date.now())).toBeLessThan(1000)
    })
})
