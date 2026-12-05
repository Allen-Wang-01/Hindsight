import { describe, expect, it } from 'vitest'
import { addDays, weekOf } from '../../domain/dates.js'

describe('addDays', () => {
    it('crosses month and year ends', () => {
        expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
        expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
        expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    })
})

describe('weekOf', () => {
    it('runs Monday to Sunday', () => {
        expect(weekOf('2026-11-30')).toEqual({ start: '2026-11-30', end: '2026-12-06' })
        expect(weekOf('2026-12-02')).toEqual({ start: '2026-11-30', end: '2026-12-06' })
        expect(weekOf('2026-12-06')).toEqual({ start: '2026-11-30', end: '2026-12-06' })
    })

    it('spans a year end', () => {
        expect(weekOf('2027-01-01')).toEqual({ start: '2026-12-28', end: '2027-01-03' })
    })
})
