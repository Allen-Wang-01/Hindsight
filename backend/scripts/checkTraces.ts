/**
 * Manual test script for the llm_traces table: seed fake rows, print the
 * most recent ones, or clean up the seed rows again.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/checkTraces.ts --seed         # insert 3 fake rows (call_site = '_seed_test')
 *   npx tsx scripts/checkTraces.ts                 # print the 10 most recent rows
 *   npx tsx scripts/checkTraces.ts --clear-seed    # delete only the seed rows
 *   npx tsx scripts/checkTraces.ts --price-check   # print computeCost() on fixed inputs; no network calls
 *   npx tsx scripts/checkTraces.ts --last-output   # print call_site + first 400 chars of the latest row's output
 *   npx tsx scripts/checkTraces.ts --summary       # per call_site: calls, total tokens, total cost, avg latency
 *   npx tsx scripts/checkTraces.ts --run           # replay the most recent agent run
 *   npx tsx scripts/checkTraces.ts --run <id>      # replay one run; a record id lists its runs
 *
 * Requires in .env: DATABASE_URL
 */
import 'dotenv/config'
import { asc, desc, eq, isNotNull } from 'drizzle-orm'
import { closeDb, pg } from '../db/client.js'
import { llmTraces, type LlmTrace } from '../db/legacy/llmTraces.js'
import { insertTrace, hashInput } from '../lib/trace.js'
import { computeCost } from '../config/modelPricing.js'

const SEED_CALL_SITE = '_seed_test'

async function seed(): Promise<void> {
    const completionInput = { prompt: 'seed completion prompt for checkTraces --seed' }
    const completionOutput = 'seed completion output'

    await insertTrace({
        callSite: SEED_CALL_SITE,
        callType: 'completion',
        model: 'gpt-5-nano',
        promptVersion: 'v1-seed',
        input: completionInput,
        output: completionOutput,
        inputChars: JSON.stringify(completionInput).length,
        inputHash: hashInput(JSON.stringify(completionInput)),
        inputTokens: 120,
        outputTokens: 45,
        totalTokens: 165,
        costUsd: 0.000231,
        latencyMs: 842,
        firstTokenMs: 210,
        status: 'ok',
    })

    const embeddingText = 'seed embedding input for checkTraces --seed'
    await insertTrace({
        callSite: SEED_CALL_SITE,
        callType: 'embedding',
        model: 'text-embedding-3-small',
        inputChars: embeddingText.length,
        inputHash: hashInput(embeddingText),
        inputTokens: 12,
        totalTokens: 12,
        status: 'ok',
    })

    await insertTrace({
        callSite: SEED_CALL_SITE,
        callType: 'completion',
        model: 'gpt-5-nano',
        status: 'error',
        error: 'seed error: simulated failure for checkTraces --seed',
    })

    console.log('Seeded 3 rows with call_site = "_seed_test"')
}

async function listRecent(): Promise<void> {
    const data = await pg
        .select({
            call_site: llmTraces.callSite,
            call_type: llmTraces.callType,
            model: llmTraces.model,
            prompt_version: llmTraces.promptVersion,
            input_tokens: llmTraces.inputTokens,
            output_tokens: llmTraces.outputTokens,
            cost_usd: llmTraces.costUsd,
            latency_ms: llmTraces.latencyMs,
            status: llmTraces.status,
            created_at: llmTraces.createdAt,
        })
        .from(llmTraces)
        .orderBy(desc(llmTraces.createdAt))
        .limit(10)

    if (data.length === 0) {
        console.log('(no rows in llm_traces)')
        return
    }

    console.table(data.map((row) => ({ ...row, created_at: row.created_at.toISOString() })))
}

interface PriceCheckRow {
    model: string
    inputTokens: number
    cachedTokens: number
    outputTokens: number
}

const PRICE_CHECK_ROWS: PriceCheckRow[] = [
    { model: 'gpt-5-nano', inputTokens: 3412, cachedTokens: 0, outputTokens: 891 },
    { model: 'gpt-5-nano', inputTokens: 3412, cachedTokens: 2048, outputTokens: 891 },
    { model: 'text-embedding-3-small', inputTokens: 284, cachedTokens: 0, outputTokens: 0 },
    { model: 'unknown-model', inputTokens: 1000, cachedTokens: 0, outputTokens: 1000 },
]

function priceCheck(): void {
    const modelWidth = Math.max(
        'model'.length,
        ...PRICE_CHECK_ROWS.map((row) => row.model.length)
    )

    const header =
        'model'.padEnd(modelWidth) +
        '  ' + 'in_tok'.padStart(6) +
        '  ' + 'cached'.padStart(6) +
        '  ' + 'out_tok'.padStart(7) +
        '  ' + 'cost_usd'

    const lines = PRICE_CHECK_ROWS.map((row) => {
        const cost = computeCost({
            model: row.model,
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens,
            cachedTokens: row.cachedTokens,
        })
        const costStr = cost === null ? 'null' : cost.toFixed(10)

        return (
            row.model.padEnd(modelWidth) +
            '  ' + String(row.inputTokens).padStart(6) +
            '  ' + String(row.cachedTokens).padStart(6) +
            '  ' + String(row.outputTokens).padStart(7) +
            '  ' + costStr
        )
    })

    console.log([header, ...lines].join('\n'))
}

async function lastOutput(): Promise<void> {
    const [row] = await pg
        .select({ call_site: llmTraces.callSite, output: llmTraces.output })
        .from(llmTraces)
        .orderBy(desc(llmTraces.createdAt))
        .limit(1)

    if (!row) {
        console.log('(no rows in llm_traces)')
        return
    }

    console.log(`call_site: ${row.call_site}`)
    console.log('output (first 400 chars):')
    console.log(String(row.output ?? '').slice(0, 400))
}

async function summary(): Promise<void> {
    const data = await pg
        .select({
            callSite: llmTraces.callSite,
            totalTokens: llmTraces.totalTokens,
            costUsd: llmTraces.costUsd,
            latencyMs: llmTraces.latencyMs,
        })
        .from(llmTraces)
        .limit(10000)

    if (data.length === 0) {
        console.log('(no rows in llm_traces)')
        return
    }

    const groups = new Map<string, { calls: number; totalTokens: number; totalCost: number; latencySum: number; latencyCount: number }>()

    for (const row of data) {
        const group = groups.get(row.callSite) ?? { calls: 0, totalTokens: 0, totalCost: 0, latencySum: 0, latencyCount: 0 }
        group.calls += 1
        group.totalTokens += row.totalTokens ?? 0
        group.totalCost += row.costUsd ?? 0
        if (row.latencyMs !== null) {
            group.latencySum += row.latencyMs
            group.latencyCount += 1
        }
        groups.set(row.callSite, group)
    }

    const rows = Array.from(groups.entries())
        .map(([callSite, g]) => ({
            callSite,
            calls: g.calls,
            totalTokens: g.totalTokens,
            totalCost: g.totalCost,
            avgLatencyMs: g.latencyCount > 0 ? g.latencySum / g.latencyCount : null,
        }))
        .sort((a, b) => b.totalCost - a.totalCost)

    const callSiteWidth = Math.max('call_site'.length, ...rows.map((r) => r.callSite.length))

    const header =
        'call_site'.padEnd(callSiteWidth) +
        '  ' + 'calls'.padStart(5) +
        '  ' + 'total_tokens'.padStart(12) +
        '  ' + 'total_cost_usd'.padStart(14) +
        '  ' + 'avg_latency_ms'

    const lines = rows.map((r) =>
        r.callSite.padEnd(callSiteWidth) +
        '  ' + String(r.calls).padStart(5) +
        '  ' + String(r.totalTokens).padStart(12) +
        '  ' + r.totalCost.toFixed(6).padStart(14) +
        '  ' + (r.avgLatencyMs !== null ? r.avgLatencyMs.toFixed(1) : 'n/a')
    )

    console.log([header, ...lines].join('\n'))
}

// ---- Run replay ----

interface ToolCallRow {
    name: string
    arguments: unknown
    ok: boolean
    errorCode?: string
    durationMs: number
    resultMeta?: { count?: number; truncated?: boolean; totalChars?: number }
}

// jsonb columns typed with the shapes the agent writes.
type RunRow = Omit<LlmTrace, 'toolCalls' | 'retrievalHits' | 'extra'> & {
    toolCalls: ToolCallRow[] | null
    retrievalHits: Array<{ record_id: string; similarity: number }> | null
    extra: Record<string, unknown> | null
}

function clip(text: string, limit: number): string {
    const flat = text.replace(/\s+/g, ' ').trim()
    return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

function ms(value: number | null): string {
    return value === null ? 'n/a' : `${(value / 1000).toFixed(1)}s`
}

async function fetchRunRows(runId: string): Promise<RunRow[]> {
    const rows = await pg
        .select()
        .from(llmTraces)
        .where(eq(llmTraces.runId, runId))
        // turn_index alone is not enough: a retried turn has two rows.
        .orderBy(asc(llmTraces.turnIndex), asc(llmTraces.createdAt))
    return rows as RunRow[]
}

/** One record can produce several runs — phase 5 runs the agent per evidence item. */
async function listRunsForRecord(recordId: string): Promise<boolean> {
    const data = await pg
        .select({
            runId: llmTraces.runId,
            createdAt: llmTraces.createdAt,
            stopReason: llmTraces.stopReason,
            costUsd: llmTraces.costUsd,
        })
        .from(llmTraces)
        .where(eq(llmTraces.recordId, recordId))
        .orderBy(desc(llmTraces.createdAt))
        .limit(500)

    const runs = new Map<string, { createdAt: string; stopReason: string | null; cost: number }>()
    for (const row of data) {
        if (!row.runId) continue
        const run = runs.get(row.runId) ?? { createdAt: row.createdAt.toISOString(), stopReason: null, cost: 0 }
        run.cost += row.costUsd ?? 0
        if (row.stopReason) run.stopReason = row.stopReason
        runs.set(row.runId, run)
    }

    if (runs.size === 0) return false

    console.log(`${runs.size} run(s) for record ${recordId}:`)
    for (const [runId, run] of runs) {
        console.log(
            `  ${runId}  ${run.createdAt}  ${run.stopReason ?? 'crashed'}  $${run.cost.toFixed(6)}`
        )
    }
    console.log('\nPass one of these run ids to replay it.')
    return true
}

async function latestRunId(): Promise<string | null> {
    const [row] = await pg
        .select({ runId: llmTraces.runId })
        .from(llmTraces)
        .where(isNotNull(llmTraces.runId))
        .orderBy(desc(llmTraces.createdAt))
        .limit(1)
    return row?.runId ?? null
}

function printRunRow(row: RunRow): void {
    const turn = `turn ${row.turnIndex ?? '?'}`
    const attempt = row.extra?.['attempt']
    const attemptLabel = typeof attempt === 'number' && attempt > 1 ? ` (attempt ${attempt})` : ''

    if (row.status === 'error') {
        console.log(`${turn}${attemptLabel}  ERROR  ${row.error ?? ''}  ${ms(row.latencyMs)}`)
        const discarded = row.extra?.['discardedChars']
        if (typeof discarded === 'number') {
            console.log(`    discarded ${discarded} chars: "${clip(row.reasoning ?? '', 160)}"`)
        }
        return
    }

    const reasoningTokens = row.extra?.['reasoningTokens']
    const cost = row.costUsd === null ? 'unpriced' : `$${row.costUsd.toFixed(6)}`
    console.log(
        `${turn}${attemptLabel}  ok  in ${row.inputTokens ?? 0} / out ${row.outputTokens ?? 0}` +
        `${typeof reasoningTokens === 'number' ? ` (reasoning ${reasoningTokens})` : ''}` +
        `  ${cost}  ${ms(row.latencyMs)}  first token ${ms(row.firstTokenMs)}`
    )

    if (row.reasoning) {
        console.log(`    ${clip(row.reasoning, 300)}`)
    }

    for (const call of row.toolCalls ?? []) {
        const status = call.ok ? '→' : `✗ ${call.errorCode ?? 'error'}`
        const meta = call.resultMeta
        const metaParts: string[] = []
        if (typeof meta?.count === 'number') metaParts.push(`count ${meta.count}`)
        if (meta?.truncated) metaParts.push(`truncated of ${meta.totalChars} chars`)
        console.log(
            `    ${status} ${call.name}(${clip(JSON.stringify(call.arguments ?? {}), 80)}) ` +
            `${call.durationMs}ms${metaParts.length > 0 ? ` · ${metaParts.join(' · ')}` : ''}`
        )
    }
}

async function replayRun(id?: string): Promise<void> {
    let runId = id
    if (!runId) {
        const latest = await latestRunId()
        if (!latest) {
            console.log('(no rows with a run_id in llm_traces)')
            return
        }
        runId = latest
    }

    const rows = await fetchRunRows(runId)
    if (rows.length === 0) {
        if (await listRunsForRecord(runId)) return
        console.log(`(no rows for run_id or record_id "${runId}")`)
        return
    }

    const first = rows[0] as RunRow
    const last = rows[rows.length - 1] as RunRow
    const okRows = rows.filter((row) => row.status === 'ok')
    const failedRows = rows.length - okRows.length
    const turns = new Set(okRows.map((row) => row.turnIndex)).size
    const toolCalls = okRows.reduce((sum, row) => sum + (row.toolCalls?.length ?? 0), 0)
    const cost = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0)

    console.log(
        `run ${runId} · ${first.model} · ${first.promptVersion ?? 'no prompt_version'} · ` +
        `origin ${String(first.extra?.['origin'] ?? 'unknown')} · ${first.createdAt.toISOString()}`
    )
    console.log('─'.repeat(72))

    for (const row of rows) {
        printRunRow(row)
    }

    console.log('─'.repeat(72))
    // Turns counts distinct ok rows: a failed attempt is another row, not another turn.
    console.log(
        `stop: ${last.stopReason ?? 'none (run crashed or was cut off)'} · ` +
        `turns ${turns} · rows ${rows.length} (${failedRows} failed attempt(s)) · ` +
        `tool calls ${toolCalls} · $${cost.toFixed(6)}`
    )

    const hits = rows.flatMap((row) => row.retrievalHits ?? [])
    if (hits.length > 0) {
        console.log(
            `retrieval hits (trace-only): ` +
            hits.map((hit) => `${hit.record_id.slice(-6)}=${hit.similarity}`).join(' ')
        )
    }

    const injected = rows.flatMap((row) => {
        const fired = row.extra?.['injectedFaults']
        return Array.isArray(fired) ? (fired as Array<{ kind: string; turn: number }>) : []
    })
    if (injected.length > 0) {
        console.log(
            `injected (deliberate, excluded from failure rates): ` +
            injected.map((fault) => `${fault.kind}@turn ${fault.turn}`).join(', ')
        )
    }

    if (rows.some((row) => row.output)) {
        const conclusion = rows.filter((row) => row.output).at(-1)
        console.log(`\nconclusion:\n${conclusion?.output ?? ''}`)
    }
}

async function clearSeed(): Promise<void> {
    // Hardcoded to the seed marker only — must never delete real traces.
    await pg.delete(llmTraces).where(eq(llmTraces.callSite, SEED_CALL_SITE))
    console.log('Deleted rows with call_site = "_seed_test"')
}

async function run(): Promise<void> {
    const mode = process.argv[2]

    if (mode === '--seed') {
        await seed()
    } else if (mode === '--clear-seed') {
        await clearSeed()
    } else if (mode === '--price-check') {
        priceCheck()
    } else if (mode === '--last-output') {
        await lastOutput()
    } else if (mode === '--summary') {
        await summary()
    } else if (mode === '--run') {
        await replayRun(process.argv[3])
    } else if (!mode) {
        await listRecent()
    } else {
        console.error(`Unknown argument: ${mode}`)
        console.error('Usage: npx tsx scripts/checkTraces.ts [--seed | --clear-seed | --price-check | --last-output | --summary | --run [id]]')
        await closeDb()
        process.exit(1)
    }

    await closeDb()
    process.exit(0)
}

run().catch(async (err: unknown) => {
    console.error(err)
    await closeDb()
    process.exit(1)
})
