/**
 * Graceful shutdown on SIGTERM / SIGINT.
 *
 * Stops accepting connections, aborts the agent runs in flight so each one
 * closes out its trace, closes the Postgres pool, then exits. A second signal
 * exits immediately.
 */
import type { Server } from 'http'
import { abortAllRuns } from '../agent/runRegistry.js'
import { closeDb } from '../db/client.js'
import { createLogger } from '../utils/logger.js'

const log = createLogger('shutdown')

/** Upper bound on the whole sequence. Must stay below fly.toml's kill_timeout. */
const SHUTDOWN_TIMEOUT_MS = 25_000

const SIGNALS = ['SIGTERM', 'SIGINT'] as const

let shuttingDown = false

/** Extra steps run after the agent runs are aborted, e.g. stopping memory upkeep. */
const extraSteps: (() => Promise<void>)[] = []

export function registerShutdownStep(step: () => Promise<void>): void {
    extraSteps.push(step)
}

export function installShutdownHandlers(server: Server): void {
    for (const signal of SIGNALS) {
        process.on(signal, () => {
            void handleSignal(signal, server)
        })
    }
}

async function handleSignal(signal: string, server: Server): Promise<void> {
    if (shuttingDown) {
        log.warn('shutdown_forced', { signal })
        process.exit(1)
    }
    shuttingDown = true
    log.info('shutdown_started', { signal })

    const forceExit = setTimeout(() => {
        log.error('shutdown_timed_out', { timeoutMs: SHUTDOWN_TIMEOUT_MS })
        process.exit(1)
    }, SHUTDOWN_TIMEOUT_MS)
    forceExit.unref?.()

    try {
        // Stops accepting new connections right away; the promise settles once
        // the open ones have ended, which is why it is awaited last.
        const serverClosed = closeServer(server)

        await abortAllRuns()
        for (const step of extraSteps) await step()
        server.closeIdleConnections?.()

        await serverClosed
        await closeDb()
    } catch (err) {
        log.error('shutdown_error', {
            error: err instanceof Error ? err.message : String(err),
        })
    }

    clearTimeout(forceExit)
    log.info('shutdown_complete')
    process.exit(0)
}

function closeServer(server: Server): Promise<void> {
    return new Promise(resolve => {
        server.close(() => resolve())
    })
}
