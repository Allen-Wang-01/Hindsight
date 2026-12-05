// Calendar-day helpers. Dates are UTC 'YYYY-MM-DD' strings until users get a time zone.

const MS_PER_DAY = 24 * 60 * 60 * 1000

export function toUtcDateString(d: Date): string {
    return d.toISOString().slice(0, 10)
}

/** `date` ('YYYY-MM-DD') moved by `days`. */
export function addDays(date: string, days: number): string {
    return toUtcDateString(new Date(Date.parse(`${date}T00:00:00Z`) + days * MS_PER_DAY))
}

/** The Monday-to-Sunday week containing `date`, as 'YYYY-MM-DD' strings. */
export function weekOf(date: string): { start: string; end: string } {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
    const start = addDays(date, -((weekday + 6) % 7))
    return { start, end: addDays(start, 6) }
}

/** Whole calendar days from `from` to `to` (both 'YYYY-MM-DD'); negative if `to` is earlier. */
export function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY)
}
