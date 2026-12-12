// Memory upkeep in the server process: finds goals and conversations due for consolidation, and users
// due for reflection, in Postgres and runs them, with per-item retry backoff and a cap on work per sweep.
// Enabled by MEMORY_UPKEEP=on.
import type { AgentLogger } from '../agent/loop.js'
import { pg } from '../db/client.js'
import type { Db } from '../db/types.js'
import { now } from '../lib/clock.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import * as userRepo from '../repositories/userRepository.js'
import { createLogger } from '../utils/logger.js'
import { consolidateGoal } from './consolidationService.js'
import { reflect } from './reflectionService.js'
import { summarizeSession } from './sessionSummaryService.js'

export const SWEEP_INTERVAL_MS = 5 * 60_000
/** A conversation is summarized once it has been quiet this long. */
export const SESSION_IDLE_MS = 30 * 60_000
/** A goal written in a conversation is consolidated this long after the last write. */
export const GOAL_SETTLE_MS = 30_000
/** A user is reflected for at most once in this period (real time). */
export const REFLECTION_INTERVAL_MS = 24 * 60 * 60_000
/** Most items run per sweep; the rest wait for the next one. */
export const SWEEP_BATCH = 20
/** Failed items are retried after 5, 10, then 20 minutes; the 4th failure gives up. */
export const RETRY_BASE_MS = 5 * 60_000
export const MAX_ATTEMPTS = 4
/** A sweep stops after this many failures in a row (e.g. the model API is down). */
export const MAX_CONSECUTIVE_FAILURES = 3
const STOP_WAIT_MS = 15_000

export function memoryUpkeepEnabled(): boolean {
    return process.env.MEMORY_UPKEEP === 'on'
}

/** What the app tells the memory upkeep about; tests pass a recorder. */
export interface MemoryJobs {
    goalsChanged(userId: string, goalIds: string[]): void
}

export interface MemoryUpkeepDeps {
    db?: Db
    consolidate?: (userId: string, goalId: string) => Promise<unknown>
    summarize?: (userId: string, sessionId: string) => Promise<unknown>
    reflect?: (userId: string) => Promise<unknown>
    /** Real time in ms, for backoff. */
    nowMs?: () => number
    logger?: AgentLogger
}

type Item = { kind: 'goal' | 'session' | 'reflection'; id: string; userId: string }
type ItemOutcome = 'done' | 'failed' | 'gave_up' | 'skipped'

export interface SweepResult {
    done: number
    failed: number
    gaveUp: number
    skipped: number
    halted: boolean
}

export interface MemoryUpkeep extends MemoryJobs {
    sweep(): Promise<SweepResult>
    start(): void
    stop(): Promise<void>
}

export function createMemoryUpkeep(deps: MemoryUpkeepDeps = {}): MemoryUpkeep {
    const db = deps.db ?? pg
    const consolidate = deps.consolidate ?? ((userId, goalId) => consolidateGoal(userId, goalId, { db }))
    const summarize = deps.summarize ?? ((userId, sessionId) => summarizeSession(userId, sessionId, { db }))
    const reflectUser = deps.reflect ?? ((userId) => reflect(userId, { db }))
    const nowMs = deps.nowMs ?? Date.now
    const log = deps.logger ?? (createLogger('memory-upkeep') as AgentLogger)

    const failures = new Map<string, { attempts: number; retryAt: number }>()
    const inFlight = new Map<string, Promise<ItemOutcome>>()
    const goalTimers = new Map<string, NodeJS.Timeout>()
    let sweepTimer: NodeJS.Timeout | undefined
    let sweeping: Promise<SweepResult> | undefined
    let stopped = false

    const keyOf = (item: Item) => `${item.kind}:${item.id}`

    /** Marks an item handled so it is not picked again until it changes. */
    async function giveUp(item: Item): Promise<void> {
        if (item.kind === 'goal') await goalRepo.markConsolidated(item.id, new Date(), db)
        else if (item.kind === 'session') await sessionRepo.markSummarized(item.id, now(), db)
        else await userRepo.markReflected(item.id, new Date(), db)
    }

    async function execute(item: Item, key: string): Promise<ItemOutcome> {
        try {
            if (item.kind === 'goal') await consolidate(item.userId, item.id)
            else if (item.kind === 'session') await summarize(item.userId, item.id)
            else await reflectUser(item.userId)
            failures.delete(key)
            return 'done'
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err)
            const attempts = (failures.get(key)?.attempts ?? 0) + 1
            if (attempts >= MAX_ATTEMPTS) {
                failures.delete(key)
                log.error('item_gave_up', { item: key, attempts, error })
                await giveUp(item).catch((e: unknown) =>
                    log.error('give_up_failed', { item: key, error: e instanceof Error ? e.message : String(e) }),
                )
                return 'gave_up'
            }
            const retryInMs = RETRY_BASE_MS * 2 ** (attempts - 1)
            failures.set(key, { attempts, retryAt: nowMs() + retryInMs })
            log.warn('item_failed', { item: key, attempts, retryInMs, error })
            return 'failed'
        }
    }

    /** Runs one item unless it is already running or waiting out a backoff. */
    function runItem(item: Item): Promise<ItemOutcome> {
        const key = keyOf(item)
        if (stopped || inFlight.has(key)) return Promise.resolve('skipped')
        const failure = failures.get(key)
        if (failure && failure.retryAt > nowMs()) return Promise.resolve('skipped')
        const run = execute(item, key).finally(() => inFlight.delete(key))
        inFlight.set(key, run)
        return run
    }

    async function runSweep(): Promise<SweepResult> {
        const result: SweepResult = { done: 0, failed: 0, gaveUp: 0, skipped: 0, halted: false }
        // Fetch extra rows so items waiting out a backoff do not crowd out the rest.
        const fetch = SWEEP_BATCH * 3
        const sessions = await sessionRepo.listNeedingSummary(new Date(now().getTime() - SESSION_IDLE_MS), fetch, db)
        const goals = await goalRepo.listNeedingConsolidation(fetch, db)
        const realNow = nowMs()
        const users = await userRepo.listNeedingReflection(
            { reflectedBefore: new Date(realNow - REFLECTION_INTERVAL_MS), quietSince: new Date(realNow - SESSION_IDLE_MS) },
            fetch,
            db,
        )
        // Reflection comes last, so it sees the summaries and progress cards written in this sweep.
        const items: Item[] = [
            ...goals.map((g) => ({ kind: 'goal' as const, id: g.id, userId: g.userId })),
            ...sessions.map((s) => ({ kind: 'session' as const, id: s.id, userId: s.userId })),
            ...users.map((u) => ({ kind: 'reflection' as const, id: u.id, userId: u.id })),
        ]

        let attempted = 0
        let failedInRow = 0
        for (const item of items) {
            if (stopped || attempted >= SWEEP_BATCH) break
            const outcome = await runItem(item)
            if (outcome === 'skipped') {
                result.skipped++
                continue
            }
            attempted++
            if (outcome === 'done') {
                result.done++
                failedInRow = 0
                continue
            }
            if (outcome === 'failed') result.failed++
            else result.gaveUp++
            if (++failedInRow >= MAX_CONSECUTIVE_FAILURES) {
                result.halted = true
                log.warn('sweep_halted', { failedInRow })
                break
            }
        }
        if (attempted > 0 || result.halted) log.info('sweep_done', { ...result })
        return result
    }

    return {
        goalsChanged(userId, goalIds) {
            if (stopped) return
            for (const goalId of new Set(goalIds)) {
                clearTimeout(goalTimers.get(goalId))
                const timer = setTimeout(() => {
                    goalTimers.delete(goalId)
                    void runItem({ kind: 'goal', id: goalId, userId })
                }, GOAL_SETTLE_MS)
                timer.unref()
                goalTimers.set(goalId, timer)
            }
        },

        sweep() {
            sweeping ??= runSweep()
                .catch((err: unknown) => {
                    log.error('sweep_error', { error: err instanceof Error ? err.message : String(err) })
                    return { done: 0, failed: 0, gaveUp: 0, skipped: 0, halted: true }
                })
                .finally(() => {
                    sweeping = undefined
                })
            return sweeping
        },

        start() {
            void this.sweep()
            sweepTimer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS)
            sweepTimer.unref()
            log.info('started', { intervalMs: SWEEP_INTERVAL_MS })
        },

        async stop() {
            stopped = true
            clearInterval(sweepTimer)
            for (const timer of goalTimers.values()) clearTimeout(timer)
            goalTimers.clear()
            // Work cut off here is picked up again by the next process's sweep.
            const pending = Promise.allSettled([...inFlight.values(), ...(sweeping ? [sweeping] : [])])
            await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS).unref())])
        },
    }
}

let active: MemoryUpkeep | undefined

/** Forwards to the running upkeep; does nothing when it is not running. */
export const memoryJobs: MemoryJobs = {
    goalsChanged(userId, goalIds) {
        active?.goalsChanged(userId, goalIds)
    },
}

/** Starts sweeping and returns a function that stops it. */
export function startMemoryUpkeep(deps: MemoryUpkeepDeps = {}): () => Promise<void> {
    const upkeep = createMemoryUpkeep(deps)
    active = upkeep
    upkeep.start()
    return async () => {
        await upkeep.stop()
        if (active === upkeep) active = undefined
    }
}
