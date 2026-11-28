import { hashInput } from './hash.js'
import { pg } from '../db/client.js'
import { llmTraces } from '../db/legacy/llmTraces.js'
import type { Db } from '../db/types.js'
import { createLogger } from '../utils/logger.js'
import { computeCost, PRICING_VERSION } from '../config/modelPricing.js'

const log = createLogger('trace')

export type CallType = 'completion' | 'embedding'
export type TraceStatus = 'ok' | 'error'

/**
 * Fields mirror the `llm_traces` columns (see backend/SQL/llm_traces.sql),
 * in camelCase. Only callSite / callType / model / status are required —
 * everything else is filled in as later phases wire it up.
 */
export interface TracePayload {
    // Subject
    userId?: string
    recordId?: string
    callSite: string
    callType: CallType

    // Model and versions
    model: string
    promptVersion?: string
    schemaVersion?: string
    pricingVersion?: string

    // Agent-run structure. Absent on single-call sites (note_analysis, embeddings).
    /** One complete agent run — one evidence item and all of its turns. */
    runId?: string
    /** 1-based turn number within the run. */
    turnIndex?: number
    /** Set only on a run's final row; a run whose rows all lack it is a run that crashed. */
    stopReason?: string

    // Input / output
    input?: unknown
    output?: string
    inputChars?: number
    inputHash?: string
    reasoning?: string
    toolCalls?: unknown
    retrievalHits?: unknown

    // Accounting
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
    costUsd?: number
    latencyMs?: number
    firstTokenMs?: number

    // Result
    status: TraceStatus
    error?: string

    extra?: unknown
}

// Re-exported so existing callers keep importing it from here.
export { hashInput }

/**
 * Insert one row into llm_traces. Never throws — a failed trace write
 * must not take down the calling LLM pipeline, so failures are only
 * logged. Callers may fire-and-forget this.
 */
export async function insertTrace(payload: TracePayload, db: Db = pg): Promise<void> {
    try {
        if (!payload.callSite || !payload.callType || !payload.model || !payload.status) {
            log.warn('trace_missing_required_field', {
                callSite: payload.callSite,
                callType: payload.callType,
                model: payload.model,
                status: payload.status,
            })
        }

        // Undefined fields are omitted by Drizzle, so the columns stay NULL.
        await db.insert(llmTraces).values({
            userId: payload.userId,
            recordId: payload.recordId,
            callSite: payload.callSite,
            callType: payload.callType,

            model: payload.model,
            promptVersion: payload.promptVersion,
            schemaVersion: payload.schemaVersion,
            pricingVersion: payload.pricingVersion,

            runId: payload.runId,
            turnIndex: payload.turnIndex,
            stopReason: payload.stopReason,

            input: payload.input,
            output: payload.output,
            inputChars: payload.inputChars,
            inputHash: payload.inputHash,
            reasoning: payload.reasoning,
            toolCalls: payload.toolCalls,
            retrievalHits: payload.retrievalHits,

            inputTokens: payload.inputTokens,
            outputTokens: payload.outputTokens,
            totalTokens: payload.totalTokens,
            costUsd: payload.costUsd,
            latencyMs: payload.latencyMs,
            firstTokenMs: payload.firstTokenMs,

            status: payload.status,
            error: payload.error,

            extra: payload.extra,
        })
    } catch (err) {
        log.error('trace_insert_failed', {
            callSite: payload.callSite,
            error: err instanceof Error ? err.message : String(err),
        })
    }
}

// ---- Recorder ----

interface StartTraceMeta {
    callSite: string
    callType: CallType
    model: string
    userId?: string
    recordId?: string
    promptVersion?: string
    input?: unknown       // omitted on the embedding path
    inputChars?: number
    inputHash?: string

    // Agent-run structure; both known before the call starts.
    runId?: string
    turnIndex?: number
}

interface FinishResult {
    output?: string
    inputTokens?: number
    outputTokens?: number
    cachedTokens?: number
    retrievalHits?: unknown
    toolCalls?: unknown
    reasoning?: string
    /** Only the turn that ends a run passes this; it isn't known any earlier. */
    stopReason?: string
}

export interface TraceRecorder {
    /** Call on the streaming path when the first token arrives. Non-streaming callers skip this. */
    markFirstToken(): void
    /** Records a successful call (status: 'ok'). Never throws. */
    finish(result: FinishResult): Promise<void>
    /** Records a failed call (status: 'error'). Never throws. */
    fail(err: unknown): Promise<void>
}

/**
 * Starts timing an LLM call and returns a recorder to close it out with
 * finish()/fail(). Works for non-streaming, streaming, and embedding
 * calls alike — it does not wrap the provider call itself, since the
 * streaming path (aiWorker) needs to consume chunks directly to drive SSE.
 *
 * Only records the start time; nothing is written to the database until
 * finish() or fail() is called.
 */
export function startTrace(meta: StartTraceMeta): TraceRecorder {
    const startedAt = Date.now()
    let firstTokenAt: number | null = null

    return {
        markFirstToken(): void {
            if (firstTokenAt === null) {
                firstTokenAt = Date.now()
            }
        },

        async finish(result: FinishResult): Promise<void> {
            const latencyMs = Date.now() - startedAt
            const firstTokenMs = firstTokenAt !== null ? firstTokenAt - startedAt : undefined

            const totalTokens = result.inputTokens !== undefined || result.outputTokens !== undefined
                ? (result.inputTokens ?? 0) + (result.outputTokens ?? 0)
                : undefined

            const costUsd = computeCost({
                model: meta.model,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
                cachedTokens: result.cachedTokens,
            }) ?? undefined

            // cachedTokens has no dedicated column — it lives in `extra` until
            // phase 2a needs it to validate prefix-cache hits.
            const extra = result.cachedTokens !== undefined
                ? { cachedTokens: result.cachedTokens }
                : undefined

            await insertTrace({
                userId: meta.userId,
                recordId: meta.recordId,
                callSite: meta.callSite,
                callType: meta.callType,
                model: meta.model,
                promptVersion: meta.promptVersion,
                pricingVersion: PRICING_VERSION,
                input: meta.input,
                output: result.output,
                inputChars: meta.inputChars,
                inputHash: meta.inputHash,
                reasoning: result.reasoning,
                toolCalls: result.toolCalls,
                retrievalHits: result.retrievalHits,
                runId: meta.runId,
                turnIndex: meta.turnIndex,
                stopReason: result.stopReason,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
                totalTokens,
                costUsd,
                latencyMs,
                firstTokenMs,
                status: 'ok',
                extra,
            })
        },

        async fail(err: unknown): Promise<void> {
            const latencyMs = Date.now() - startedAt
            const firstTokenMs = firstTokenAt !== null ? firstTokenAt - startedAt : undefined

            await insertTrace({
                userId: meta.userId,
                recordId: meta.recordId,
                callSite: meta.callSite,
                callType: meta.callType,
                model: meta.model,
                promptVersion: meta.promptVersion,
                pricingVersion: PRICING_VERSION,
                input: meta.input,
                inputChars: meta.inputChars,
                inputHash: meta.inputHash,
                runId: meta.runId,
                turnIndex: meta.turnIndex,
                latencyMs,
                firstTokenMs,
                status: 'error',
                error: err instanceof Error ? err.message : String(err),
            })
        },
    }
}
