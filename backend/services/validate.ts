import { GOAL_TYPES, type GoalType } from '../db/schema/index.js'
import { DomainValidationError } from './errors.js'

export function requireTitle(value: string, label = 'title'): string {
    const trimmed = value.trim()
    if (trimmed.length === 0) throw new DomainValidationError('invalid_title', `${label} must not be empty`)
    return trimmed
}

/** Accepts a real calendar date as 'YYYY-MM-DD', or null to clear. */
export function requireDate(value: string | null): string | null {
    if (value === null) return null
    const valid =
        /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
    if (!valid) throw new DomainValidationError('invalid_date', `Invalid date: ${value}`)
    return value
}

export function requireGoalType(value: string): GoalType {
    if (!(GOAL_TYPES as readonly string[]).includes(value)) {
        throw new DomainValidationError('invalid_type', `Invalid goal type: ${value}`)
    }
    return value as GoalType
}

/** Trims optional text; empty becomes null. */
export function optionalText(value: string | null | undefined): string | null | undefined {
    if (value === undefined || value === null) return value
    const trimmed = value.trim()
    return trimmed.length === 0 ? null : trimmed
}

/** True if `ids` is exactly a permutation of `existing`. */
export function isPermutation(ids: string[], existing: string[]): boolean {
    if (ids.length !== existing.length) return false
    const set = new Set(ids)
    return set.size === ids.length && existing.every((id) => set.has(id))
}
