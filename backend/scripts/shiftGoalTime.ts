/**
 * Moves one of the demo user's goals back in time, as if days had passed: its creation time, due dates,
 * progress, blockers and change history all move back by the same number of days.
 * For manual testing of stalled and overdue cards.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/shiftGoalTime.ts --goal <goalId> --days <n>        # preview only
 *   npx tsx scripts/shiftGoalTime.ts --goal <goalId> --days <n> --yes  # write
 *
 * Requires DATABASE_URL and DEMO_USER_EMAIL in .env.
 */
import 'dotenv/config'
import { closeDb } from '../db/client.js'
import { addDays } from '../domain/dates.js'
import { computeStatus, type StatusResult } from '../domain/goalStatus.js'
import { now } from '../lib/clock.js'
import * as goalRepo from '../repositories/goalRepository.js'
import { shiftGoalTimes } from '../repositories/goalTimeShiftRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import { findByEmail } from '../repositories/userRepository.js'

const MAX_DAYS = 365
const DAY_MS = 86_400_000

function value(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`)
    return index >= 0 ? process.argv[index + 1] : undefined
}

function fail(message: string): never {
    console.error(message)
    process.exit(1)
}

function describe(status: StatusResult): string {
    const reasons = status.reasons.map((r) => {
        if (r.code === 'idle') return `idle ${r.idleDays}d (threshold ${r.threshold}d)`
        if (r.code === 'goal_overdue') return `goal overdue ${r.daysOverdue}d`
        return `milestone "${r.title}" overdue ${r.daysOverdue}d`
    })
    return reasons.length > 0 ? `${status.status}: ${reasons.join(', ')}` : status.status
}

async function main(): Promise<void> {
    const goalId = value('goal')
    const days = Number(value('days'))
    if (!goalId) fail('Pass --goal <goalId>')
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) fail(`--days must be an integer from 1 to ${MAX_DAYS}`)

    const email = process.env['DEMO_USER_EMAIL']
    if (!email) fail('DEMO_USER_EMAIL must be set in .env')
    const user = await findByEmail(email)
    if (!user) fail(`No user with email ${email}`)
    const goal = await goalRepo.findById(user.id, goalId)
    if (!goal) fail(`No goal ${goalId} for the demo user`)

    const [milestones, lastProgressAt] = await Promise.all([
        milestoneRepo.listByGoal(goal.id),
        progressRepo.lastOccurredAt(goal.id),
    ])
    const today = now()
    const before = computeStatus({ goal, milestones, lastProgressAt, now: today })
    const shiftDate = (d: string | null) => (d ? addDays(d, -days) : null)
    const after = computeStatus({
        goal: { ...goal, dueDate: shiftDate(goal.dueDate), createdAt: new Date(goal.createdAt.getTime() - days * DAY_MS) },
        milestones: milestones.map((m) => ({ ...m, dueDate: shiftDate(m.dueDate) })),
        lastProgressAt: lastProgressAt ? new Date(lastProgressAt.getTime() - days * DAY_MS) : null,
        now: today,
    })

    console.log(`Goal: ${goal.title} (${goal.type}, ${goal.lifecycle})`)
    console.log(`Created:       ${goal.createdAt.toISOString()} -> ${new Date(goal.createdAt.getTime() - days * DAY_MS).toISOString()}`)
    console.log(`Due:           ${goal.dueDate ?? '-'} -> ${shiftDate(goal.dueDate) ?? '-'}`)
    console.log(
        `Last progress: ${lastProgressAt?.toISOString() ?? '-'} -> ${lastProgressAt ? new Date(lastProgressAt.getTime() - days * DAY_MS).toISOString() : '-'}`,
    )
    console.log(`Status:        ${describe(before)} -> ${describe(after)}`)

    if (!process.argv.includes('--yes')) {
        console.log(`\nPreview only. Add --yes to move this goal back ${days} days.`)
        return
    }
    const shifted = await shiftGoalTimes(goal.id, days)
    console.log(`\nShifted back ${days} days:`, shifted)
}

main()
    .catch((err) => {
        console.error(err instanceof Error ? err.message : err)
        process.exitCode = 1
    })
    .finally(() => closeDb())
