import { describe, expect, it } from 'vitest'
import { daysBetween, toUtcDateString } from '../../domain/dates.js'
import { computeStatus, STALL_DAYS, type StatusInput } from '../../domain/goalStatus.js'

const NOW = new Date('2026-11-27T10:00:00Z')

function daysAgo(n: number): Date {
    return new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000)
}

type Overrides = Partial<Omit<StatusInput, 'goal'>> & { goal?: Partial<StatusInput['goal']> }

function input(overrides: Overrides = {}): StatusInput {
    return {
        goal: { type: 'learning', lifecycle: 'active', dueDate: null, createdAt: daysAgo(30), ...overrides.goal },
        milestones: overrides.milestones ?? [],
        lastProgressAt: overrides.lastProgressAt === undefined ? daysAgo(1) : overrides.lastProgressAt,
        now: overrides.now ?? NOW,
    }
}

describe('dates', () => {
    it('formats UTC dates and counts calendar days', () => {
        expect(toUtcDateString(new Date('2026-11-27T23:59:59Z'))).toBe('2026-11-27')
        expect(daysBetween('2026-11-20', '2026-11-27')).toBe(7)
        expect(daysBetween('2026-11-27', '2026-11-20')).toBe(-7)
        expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1)
    })
})

describe('computeStatus', () => {
    it('is in_progress with recent progress and nothing overdue', () => {
        expect(computeStatus(input())).toEqual({ status: 'in_progress', reasons: [] })
    })

    it('is achieved or archived from lifecycle, ignoring other rules', () => {
        const stale = { lastProgressAt: daysAgo(100), goal: { dueDate: '2026-01-01' } }
        expect(computeStatus(input({ ...stale, goal: { ...stale.goal, lifecycle: 'completed' } }))).toEqual({
            status: 'achieved',
            reasons: [],
        })
        expect(computeStatus(input({ ...stale, goal: { ...stale.goal, lifecycle: 'archived' } }))).toEqual({
            status: 'archived',
            reasons: [],
        })
    })

    it('stalls a learning goal at exactly 7 idle days, not 6', () => {
        expect(computeStatus(input({ lastProgressAt: daysAgo(6) })).status).toBe('in_progress')
        expect(computeStatus(input({ lastProgressAt: daysAgo(7) }))).toEqual({
            status: 'stalled',
            reasons: [{ code: 'idle', idleDays: 7, threshold: 7, since: 'progress' }],
        })
    })

    it('uses the project threshold of 10 days', () => {
        const project = { goal: { type: 'project' as const } }
        expect(computeStatus(input({ ...project, lastProgressAt: daysAgo(9) })).status).toBe('in_progress')
        expect(computeStatus(input({ ...project, lastProgressAt: daysAgo(10) })).status).toBe('stalled')
        expect(STALL_DAYS.project).toBe(10)
    })

    it('counts idle days from creation for a new goal without progress', () => {
        expect(computeStatus(input({ lastProgressAt: null, goal: { createdAt: daysAgo(3) } })).status).toBe(
            'in_progress',
        )
        expect(computeStatus(input({ lastProgressAt: null, goal: { createdAt: daysAgo(8) } })).reasons).toEqual([
            { code: 'idle', idleDays: 8, threshold: 7, since: 'created' },
        ])
    })

    it('counts calendar days, not 24-hour periods', () => {
        // 23:00 the day before counts as one day ago at 10:00 today.
        const result = computeStatus(
            input({ lastProgressAt: new Date('2026-11-20T23:00:00Z'), goal: { createdAt: daysAgo(60) } }),
        )
        expect(result.reasons).toEqual([{ code: 'idle', idleDays: 7, threshold: 7, since: 'progress' }])
    })

    it('is off_track when a pending milestone is past due, but not when due today or done', () => {
        const result = computeStatus(
            input({
                milestones: [
                    { id: 'm1', title: 'Due today', dueDate: '2026-11-27', status: 'pending' },
                    { id: 'm2', title: 'Late', dueDate: '2026-11-24', status: 'pending' },
                    { id: 'm3', title: 'Done late', dueDate: '2026-11-01', status: 'done' },
                    { id: 'm4', title: 'No date', dueDate: null, status: 'pending' },
                ],
            }),
        )
        expect(result).toEqual({
            status: 'off_track',
            reasons: [
                { code: 'milestone_overdue', milestoneId: 'm2', title: 'Late', dueDate: '2026-11-24', daysOverdue: 3 },
            ],
        })
    })

    it('is off_track when the goal itself is past due', () => {
        expect(computeStatus(input({ goal: { dueDate: '2026-11-26' } }))).toEqual({
            status: 'off_track',
            reasons: [{ code: 'goal_overdue', dueDate: '2026-11-26', daysOverdue: 1 }],
        })
    })

    it('prefers off_track over stalled and lists every reason', () => {
        const result = computeStatus(
            input({
                lastProgressAt: daysAgo(12),
                goal: { dueDate: '2026-11-25' },
                milestones: [
                    { id: 'a', title: 'A', dueDate: '2026-11-20', status: 'pending' },
                    { id: 'b', title: 'B', dueDate: '2026-11-10', status: 'pending' },
                ],
            }),
        )
        expect(result.status).toBe('off_track')
        expect(result.reasons.map((r) => r.code)).toEqual([
            'goal_overdue',
            'milestone_overdue',
            'milestone_overdue',
            'idle',
        ])
        // Most overdue milestone first.
        expect(result.reasons[1]).toMatchObject({ milestoneId: 'b', daysOverdue: 17 })
    })
})
