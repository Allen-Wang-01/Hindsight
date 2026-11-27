// Calendar-day helpers. Dates are UTC 'YYYY-MM-DD' strings until users get a time zone.

const MS_PER_DAY = 24 * 60 * 60 * 1000

export function toUtcDateString(d: Date): string {
    return d.toISOString().slice(0, 10)
}

/** Whole calendar days from `from` to `to` (both 'YYYY-MM-DD'); negative if `to` is earlier. */
export function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY)
}
