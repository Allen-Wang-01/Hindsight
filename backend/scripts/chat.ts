/**
 * Interactive goal chat in the terminal, as the demo user, against the shared database.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/chat.ts                         # new conversation (created on the first message)
 *   npx tsx scripts/chat.ts --session <id>          # continue a conversation
 *   npx tsx scripts/chat.ts --preload <goalId>      # new conversation with a goal preloaded (repeatable)
 *   npx tsx scripts/chat.ts --model <model>         # override the model
 *   npx tsx scripts/chat.ts --log                   # structured logs alongside the chat
 *   npx tsx scripts/chat.ts --no-trace              # skip the llm_traces writes
 *
 * Fault injection (requires AGENT_FAULT_INJECTION=on in .env), repeatable. Each fault fires once
 * per chat, on the first matching call in any message:
 *   npx tsx scripts/chat.ts --fault tool-error:record_progress
 *
 * Type /exit (or Ctrl+C at the prompt) to quit. Ctrl+C while the agent is replying cancels that reply.
 *
 * Requires OPENAI_API_KEY, DATABASE_URL and DEMO_USER_EMAIL in .env.
 */
import 'dotenv/config'
import { createInterface } from 'node:readline/promises'
import { createFaultPlan, isFaultInjectionEnabled, parseFault } from '../agent/faults.js'
import type { FaultPlan } from '../agent/faults.js'
import { DEFAULT_MODEL, SILENT_LOGGER } from '../agent/loop.js'
import type { AgentHooks, AgentRunResult } from '../agent/loop.js'
import { GOAL_TOOLS } from '../agent/tools/goalTools.js'
import { closeDb } from '../db/client.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { findByEmail } from '../repositories/userRepository.js'
import { sendMessage } from '../services/conversationService.js'
import { ConversationRunError, SessionBusyError } from '../services/errors.js'
import { createLogger } from '../utils/logger.js'

const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const CYAN = '\x1b[36m'
const YELLOW = '\x1b[33m'
const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const RESET = '\x1b[0m'

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`)
    return index === -1 ? undefined : process.argv[index + 1]
}

function repeatedArg(name: string): string[] {
    const values: string[] = []
    process.argv.forEach((token, index) => {
        const value = process.argv[index + 1]
        if (token === `--${name}` && value) values.push(value)
    })
    return values
}

const model = arg('model') ?? DEFAULT_MODEL
const resumeSessionId = arg('session')
const preloadGoalIds = repeatedArg('preload')
const faultSpecs = repeatedArg('fault')
const wantsTrace = !process.argv.includes('--no-trace')
const logger = process.argv.includes('--log') ? createLogger('agent') : SILENT_LOGGER

function fail(message: string): never {
    console.error(`${RED}${message}${RESET}`)
    process.exit(1)
}

function money(value: number | null): string {
    return value === null ? 'unpriced' : `$${value.toFixed(4)}`
}

function clip(text: string, limit: number): string {
    return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function createHooks(): AgentHooks {
    let atLineStart = true
    const write = (text: string) => {
        process.stdout.write(text)
        atLineStart = text.endsWith('\n')
    }
    const newline = () => {
        if (!atLineStart) write('\n')
    }

    return {
        onTextDelta(delta) {
            write(delta)
        },
        onTurnEnd() {
            newline()
        },
        onToolStart(name) {
            newline()
            write(`${DIM}  → ${name} running…${RESET}`)
        },
        onToolEnd(call) {
            const status = call.ok ? `${GREEN}✓${RESET}` : `${RED}✗ ${call.errorCode ?? 'error'}${RESET}`
            const args = clip(JSON.stringify(call.arguments), 140)
            write(`\r\x1b[2K  ${YELLOW}→${RESET} ${BOLD}${call.name}${RESET} ${DIM}${args}${RESET} ${status} ${DIM}${call.durationMs}ms${RESET}\n`)
        },
        onStreamRetry(retry) {
            newline()
            write(`${RED}  ✗ stream died (${retry.reason}); retrying in ${retry.delayMs}ms${RESET}\n`)
        },
    }
}

function printFooter(result: AgentRunResult, runId: string): void {
    const t = result.totals
    if (result.stopReason === 'aborted') console.log(`${RED}✗ reply cancelled${RESET}`)
    if (result.stopReason === 'incomplete') console.log(`${RED}✗ reply truncated (${result.stopDetail})${RESET}`)
    console.log(
        `${DIM}  turns ${t.turns} · tools ${t.toolCalls} · tokens ${t.inputTokens}/${t.outputTokens} ` +
            `(cached ${t.cachedTokens}) · ${money(t.costUsd)} · ${(t.latencyMs / 1000).toFixed(1)}s · ` +
            `stop ${result.stopReason}${RESET}`,
    )
    if (wantsTrace) console.log(`${DIM}  trace: npx tsx scripts/checkTraces.ts --run ${runId}${RESET}`)
}

function buildFaultPlan(): FaultPlan | null {
    if (faultSpecs.length === 0) return null
    if (!isFaultInjectionEnabled()) {
        fail('fault injection is off — set AGENT_FAULT_INJECTION=on in .env to use --fault')
    }
    const toolNames = GOAL_TOOLS.map((tool) => (tool as { name: string }).name)
    try {
        return createFaultPlan(faultSpecs.map((spec) => parseFault(spec, toolNames)))
    } catch (err) {
        fail(err instanceof Error ? err.message : String(err))
    }
}

async function main(): Promise<void> {
    if (!process.env['OPENAI_API_KEY']) fail('OPENAI_API_KEY must be set in .env')
    const email = process.env['DEMO_USER_EMAIL']
    if (!email) fail('DEMO_USER_EMAIL must be set in .env')

    const user = await findByEmail(email)
    if (!user) fail('the demo user does not exist in the users table')

    let sessionId: string | null = null
    if (resumeSessionId) {
        const session = await sessionRepo.findById(user.id, resumeSessionId)
        if (!session) fail(`no session ${resumeSessionId} for the demo user`)
        sessionId = session.id
        if (preloadGoalIds.length > 0) console.log(`${YELLOW}--preload is ignored when continuing a session${RESET}`)
    }

    const faults = buildFaultPlan()
    const hooks = createHooks()
    let running: AbortController | null = null

    const rl = createInterface({ input: process.stdin, output: process.stdout })

    const quit = async () => {
        rl.close()
        if (sessionId) {
            console.log(`\n${DIM}session: ${sessionId}${RESET}`)
            console.log(`${DIM}continue with: npx tsx scripts/chat.ts --session ${sessionId}${RESET}`)
        }
        await closeDb()
        process.exit(0)
    }

    rl.on('SIGINT', () => {
        if (running) {
            running.abort('cancelled from the terminal')
        } else {
            void quit()
        }
    })

    console.log(
        `${BOLD}goal chat${RESET} ${DIM}· ${user.email} · ${model} · ` +
            `${sessionId ? `session ${sessionId}` : 'new session'}${RESET}`,
    )

    while (true) {
        let text: string
        try {
            text = await rl.question(`\n${CYAN}you ›${RESET} `)
        } catch {
            return quit()
        }
        if (text.trim() === '/exit') return quit()
        if (text.trim() === '') continue

        running = new AbortController()
        const firedBefore = faults?.fired.length ?? 0
        try {
            const { sessionId: id, runId, result } = await sendMessage(user.id, sessionId, text, {
                ...(sessionId === null && preloadGoalIds.length > 0 ? { preloadGoalIds } : {}),
                hooks,
                signal: running.signal,
                faults,
                model,
                logger,
                trace: wantsTrace,
                origin: 'cli',
            })
            sessionId = id
            const fired = faults?.fired.slice(firedBefore) ?? []
            for (const fault of fired) {
                console.log(`${YELLOW}  injected: ${fault.kind}${fault.tool ? `:${fault.tool}` : ''} on turn ${fault.turn}${RESET}`)
            }
            printFooter(result, runId)
        } catch (err) {
            if (err instanceof ConversationRunError) {
                // The session exists even when its first message failed; keep using it.
                sessionId = err.sessionId
                console.log(`\n${RED}✗ ${err.message}${RESET}`)
                if (wantsTrace) console.log(`${DIM}  trace: npx tsx scripts/checkTraces.ts --run ${err.runId}${RESET}`)
            } else if (err instanceof SessionBusyError) {
                console.log(`${RED}this session is busy with another run; try again shortly${RESET}`)
            } else {
                console.log(`\n${RED}✗ ${err instanceof Error ? err.message : String(err)}${RESET}`)
            }
        } finally {
            running = null
        }
    }
}

main().catch(async (err: unknown) => {
    console.error(err)
    await closeDb()
    process.exit(1)
})
