/**
 * Feed card statistics for the demo user: how many cards each source and kind raised, how many were
 * taken up (Do it or Chat), dismissed (by reason), and left (expired, resolved, stale).
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/checkFeed.ts             # the last 30 days
 *   npx tsx scripts/checkFeed.ts --days 90
 *
 * Requires DATABASE_URL and DEMO_USER_EMAIL in .env.
 */
import 'dotenv/config'
import { closeDb } from '../db/client.js'
import { now } from '../lib/clock.js'
import { listRaisedSince } from '../repositories/suggestionRepository.js'
import { findByEmail } from '../repositories/userRepository.js'

interface Row {
    raised: number
    open: number
    executed: number
    chatted: number
    dismissed: Record<string, number>
    resolved: number
    expired: number
    stale: number
}

function fail(message: string): never {
    console.error(message)
    process.exit(1)
}

async function main(): Promise<void> {
    const index = process.argv.indexOf('--days')
    const days = index >= 0 ? Number(process.argv[index + 1]) : 30
    if (!Number.isInteger(days) || days < 1) fail('--days must be a positive integer')

    const email = process.env['DEMO_USER_EMAIL']
    if (!email) fail('DEMO_USER_EMAIL must be set in .env')
    const user = await findByEmail(email)
    if (!user) fail(`No user with email ${email}`)

    const cards = await listRaisedSince(user.id, new Date(now().getTime() - days * 86_400_000))
    const rows = new Map<string, Row>()
    for (const c of cards) {
        const key = `${c.source} / ${c.kind}`
        const row = rows.get(key) ?? { raised: 0, open: 0, executed: 0, chatted: 0, dismissed: {}, resolved: 0, expired: 0, stale: 0 }
        row.raised++
        if (c.status === 'active' || c.status === 'snoozed') row.open++
        else if (c.status === 'dismissed') {
            const reason = c.dismissReason ?? 'no reason'
            row.dismissed[reason] = (row.dismissed[reason] ?? 0) + 1
        } else row[c.status]++
        rows.set(key, row)
    }

    console.log(`Feed cards raised in the last ${days} days: ${cards.length}\n`)
    for (const [key, r] of [...rows].sort()) {
        const takenUp = r.executed + r.chatted
        const closed = r.raised - r.open
        const rate = closed > 0 ? `${Math.round((takenUp / closed) * 100)}%` : '-'
        const dismissed = Object.entries(r.dismissed).map(([reason, n]) => `${reason} ${n}`).join(', ') || '0'
        console.log(`${key}`)
        console.log(`  raised ${r.raised} · open ${r.open} · taken up ${takenUp} (do it ${r.executed}, chat ${r.chatted}) · uptake ${rate} of closed`)
        console.log(`  dismissed: ${dismissed} · resolved ${r.resolved} · expired ${r.expired} · stale ${r.stale}`)
    }
}

main()
    .catch((err) => {
        console.error(err instanceof Error ? err.message : err)
        process.exitCode = 1
    })
    .finally(() => closeDb())
