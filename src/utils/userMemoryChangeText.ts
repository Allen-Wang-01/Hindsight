// Readable one-line descriptions of user memory changes, for the Memory page history.
import type { UserMemoryChange, UserMemoryKind, UserMemoryValue } from '../types/api'
import { formatDate } from './dates'

export const KIND_LABELS: Record<UserMemoryKind, string> = {
    preference: 'preference',
    fact: 'fact',
    context: 'current context',
}

function quote(text: string): string {
    return `“${text.length > 80 ? `${text.slice(0, 79)}…` : text}”`
}

function untilText(value: string | null): string {
    return value ? formatDate(value) : 'none'
}

/** What changed between two values, e.g. "“A” → “B”; until: none → Dec 20". */
function diffText(before: UserMemoryValue, after: UserMemoryValue): string {
    const parts: string[] = []
    if (before.content !== after.content) parts.push(`${quote(before.content)} → ${quote(after.content)}`)
    if (before.kind !== after.kind) parts.push(`kind: ${KIND_LABELS[before.kind]} → ${KIND_LABELS[after.kind]}`)
    if (before.validUntil !== after.validUntil) {
        parts.push(`until: ${untilText(before.validUntil)} → ${untilText(after.validUntil)}`)
    }
    return parts.join('; ')
}

export function userMemoryChangeText(change: UserMemoryChange): string {
    const { oldValue, newValue } = change
    switch (change.kind) {
        case 'create':
            return newValue ? `Remembered ${quote(newValue.content)}` : 'Remembered a memory you later deleted'
        case 'update':
            return oldValue && newValue ? `Changed ${diffText(oldValue, newValue)}` : 'Changed a memory you later deleted'
        case 'archive':
            return oldValue ? `Forgot ${quote(oldValue.content)}` : 'Forgot a memory you later deleted'
        case 'restore':
            return newValue ? `Restored ${quote(newValue.content)}` : 'Restored a memory you later deleted'
        case 'delete':
            return 'Deleted a memory'
    }
}
