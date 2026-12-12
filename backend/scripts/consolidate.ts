/**
 * Runs memory upkeep right away against the shared database: the same code the server's upkeep runs.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/consolidate.ts --goal <goalId>       # embed and summarize one goal's progress (repeatable)
 *   npx tsx scripts/consolidate.ts --session <sessionId> # summarize one conversation, infer goal links and progress cards (repeatable)
 *   npx tsx scripts/consolidate.ts --all                 # every goal, and every conversation with new messages
 *   npx tsx scripts/consolidate.ts --reflect             # reflect now and raise feed cards (ignores the once-a-day rule)
 *   npx tsx scripts/consolidate.ts --sweep               # one sweep as the server runs it (all users, idle rule applies)
 *
 * --goal, --session, --all and --reflect act as the demo user. Requires OPENAI_API_KEY, DATABASE_URL and DEMO_USER_EMAIL in .env.
 */
import 'dotenv/config'
import { closeDb } from '../db/client.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { findByEmail } from '../repositories/userRepository.js'
import { consolidateGoal } from '../services/consolidationService.js'
import { createMemoryUpkeep } from '../services/memoryUpkeep.js'
import { reflect } from '../services/reflectionService.js'
import { summarizeSession } from '../services/sessionSummaryService.js'

function values(name: string): string[] {
    const out: string[] = []
    process.argv.forEach((token, index) => {
        const value = process.argv[index + 1]
        if (token === `--${name}` && value) out.push(value)
    })
    return out
}

function fail(message: string): never {
    console.error(message)
    process.exit(1)
}

async function main(): Promise<void> {
    if (process.argv.includes('--sweep')) {
        console.log(await createMemoryUpkeep().sweep())
        return
    }

    const email = process.env['DEMO_USER_EMAIL']
    if (!email) fail('DEMO_USER_EMAIL must be set in .env')
    const user = await findByEmail(email)
    if (!user) fail(`No user with email ${email}`)

    if (process.argv.includes('--reflect')) {
        console.log('reflection:', await reflect(user.id))
        return
    }

    const all = process.argv.includes('--all')
    const goalIds = all ? (await goalRepo.listByUser(user.id, {})).map((g) => g.id) : values('goal')
    const sessionIds = all
        ? (await sessionRepo.listByUser(user.id, { limit: 1000 })).map((s) => s.id)
        : values('session')
    if (goalIds.length === 0 && sessionIds.length === 0) {
        fail('Pass --goal <id>, --session <id>, --all, --reflect or --sweep')
    }

    for (const goalId of goalIds) {
        const result = await consolidateGoal(user.id, goalId)
        console.log(`goal ${goalId}: embedded ${result.embedded}, folded into summary ${result.summarized}`)
    }
    for (const sessionId of sessionIds) {
        const r = await summarizeSession(user.id, sessionId)
        console.log(`session ${sessionId}: ${r.status}, inferred goal links ${r.linkedGoals}, progress cards ${r.cards}`)
    }
}

main()
    .catch((err) => {
        console.error(err instanceof Error ? err.message : err)
        process.exitCode = 1
    })
    .finally(() => closeDb())
