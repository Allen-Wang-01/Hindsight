// Display helpers for dates. Calendar dates are 'YYYY-MM-DD'; timestamps are ISO strings.
import dayjs from 'dayjs'

/** "Dec 4, 2026"; the year is dropped when it is the current one. */
export function formatDate(date: string): string {
    const d = dayjs(date)
    return d.year() === dayjs().year() ? d.format('MMM D') : d.format('MMM D, YYYY')
}

/** "Dec 4, 14:05" for a timestamp. */
export function formatDateTime(iso: string): string {
    const d = dayjs(iso)
    return d.year() === dayjs().year() ? d.format('MMM D, HH:mm') : d.format('MMM D, YYYY HH:mm')
}

/** "14:05" today, "Dec 4, 14:05" this year, "Dec 4, 2025 14:05" before. */
export function formatMessageTime(iso: string): string {
    const d = dayjs(iso)
    return d.isSame(dayjs(), 'day') ? d.format('HH:mm') : formatDateTime(iso)
}

/** "today", "yesterday", "3 days ago", by calendar day in the browser's time zone. */
export function daysAgo(iso: string): string {
    const days = dayjs().startOf('day').diff(dayjs(iso).startOf('day'), 'day')
    if (days <= 0) return 'today'
    if (days === 1) return 'yesterday'
    return `${days} days ago`
}

export function plural(n: number, word: string): string {
    return `${n} ${word}${n === 1 ? '' : 's'}`
}
