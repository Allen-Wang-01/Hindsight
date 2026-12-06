// Background upkeep of one goal: embed its progress for retrieval and fold older progress into a rolling summary.
import { pg } from '../db/client.js'
import type { Goal, ProgressEvent } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { embedTexts, type EmbedTexts } from '../lib/embedTexts.js'
import { completeText, type TextClient } from '../lib/llmText.js'
import * as evidenceRepo from '../repositories/evidenceRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import { RECENT_PROGRESS_LIMIT } from './dossierService.js'
import { mutateGoal } from './goalMutation.js'

export const PROGRESS_SUMMARY_CALL_SITE = 'progress_summary'
export const PROGRESS_EMBEDDING_CALL_SITE = 'embedding_progress_event'
export const PROGRESS_SUMMARY_PROMPT_VERSION = 'progress-summary-v1'
/** Fold only once this many entries beyond the recent list have piled up, so the summary is not rewritten per entry. */
export const SUMMARY_BATCH = 5
export const PROGRESS_SUMMARY_MAX_CHARS = 1500

const SUMMARY_INSTRUCTIONS = [
    "You keep a rolling summary of a user's progress on one goal.",
    'Merge the current summary with the older progress entries given, into one updated summary.',
    'Keep concrete numbers, dates and how things changed over time; note recurring patterns; merge repeated entries.',
    `Write plain prose in the language of the entries, at most ${PROGRESS_SUMMARY_MAX_CHARS} characters. No headings, no lists.`,
    'Reply with the summary only.',
].join(' ')

export interface ConsolidationDeps {
    db?: Db
    client?: TextClient
    embed?: EmbedTexts
    /** Write LLM calls to llm_traces. Defaults to true. */
    trace?: boolean
}

export interface ConsolidationResult {
    embedded: number
    summarized: number
}

function day(d: Date): string {
    return d.toISOString().slice(0, 10)
}

/** The text stored and embedded for one progress entry. */
export function progressEvidenceText(goal: Goal, event: ProgressEvent): string {
    return `${goal.title} · ${day(event.occurredAt)}: ${event.summary}`
}

/** Embeds entries that have no embedding yet, or whose text changed (a correction, a renamed goal). */
async function embedProgress(goal: Goal, deps: ConsolidationDeps, db: Db): Promise<number> {
    const rows = await progressRepo.listWithEvidence(goal.id, db)
    const stale = rows
        .map((r) => ({ event: r.event, text: progressEvidenceText(goal, r.event), old: r.embeddedContent }))
        .filter((r) => r.text !== r.old)
    if (stale.length === 0) return 0

    const vectors = await (deps.embed ?? embedTexts)(
        stale.map((r) => r.text),
        { callSite: PROGRESS_EMBEDDING_CALL_SITE, userId: goal.userId, recordId: goal.id },
    )
    for (const [i, row] of stale.entries()) {
        await evidenceRepo.upsert(
            {
                userId: goal.userId,
                kind: 'progress_event',
                sourceId: row.event.id,
                goalId: goal.id,
                content: row.text,
                embedding: vectors[i]!,
                occurredAt: row.event.occurredAt,
            },
            db,
        )
    }
    return stale.length
}

/** Folds the entries beyond the recent list into goals.progress_summary once enough have piled up. */
async function foldIntoSummary(goal: Goal, deps: ConsolidationDeps, db: Db): Promise<number> {
    const unsummarized = await progressRepo.listUnsummarized(goal.id, {}, db)
    if (unsummarized.length < RECENT_PROGRESS_LIMIT + SUMMARY_BATCH) return 0

    const older = unsummarized.slice(RECENT_PROGRESS_LIMIT).reverse()
    const input = [
        `Goal: ${goal.title}`,
        '',
        'Current summary:',
        goal.progressSummary ?? '(none yet)',
        '',
        'Older entries to fold in (oldest first):',
        ...older.map((e) => `- ${day(e.occurredAt)} [${e.kind}] ${e.summary}`),
    ].join('\n')

    const text = await completeText({
        callSite: PROGRESS_SUMMARY_CALL_SITE,
        promptVersion: PROGRESS_SUMMARY_PROMPT_VERSION,
        instructions: SUMMARY_INSTRUCTIONS,
        input,
        userId: goal.userId,
        recordId: goal.id,
        maxOutputTokens: 2000,
        timeoutMs: 60_000,
        ...(deps.client ? { client: deps.client } : {}),
        ...(deps.trace === false ? { trace: false } : {}),
    })
    const summary = [...text].slice(0, PROGRESS_SUMMARY_MAX_CHARS).join('')
    if (!summary) return 0

    // Bumps the version so cached dossiers in conversations are re-rendered.
    const { result: folded } = await mutateGoal(goal.userId, goal.id, { db, allowInactive: true }, async ({ tx, goal: locked, at }) => {
        // Another pass may have folded these entries while the summary was being written.
        const still = new Set((await progressRepo.listUnsummarized(goal.id, {}, tx)).map((e) => e.id))
        if (locked.progressSummary !== goal.progressSummary || !older.every((e) => still.has(e.id))) {
            return { result: false, changes: [] }
        }
        await goalRepo.update(goal.id, { progressSummary: summary }, tx)
        await progressRepo.markSummarized(goal.id, older.map((e) => e.id), at, tx)
        return { result: true, changes: [], touched: true }
    })
    return folded ? older.length : 0
}

/** Runs both steps for one goal and records the pass. A goal that no longer exists is skipped. */
export async function consolidateGoal(
    userId: string,
    goalId: string,
    deps: ConsolidationDeps = {},
): Promise<ConsolidationResult> {
    const db = deps.db ?? pg
    // Real time, compared with updated_at: a change made during this pass leaves the goal due again.
    const startedAt = new Date()
    const goal = await goalRepo.findById(userId, goalId, db)
    if (!goal) return { embedded: 0, summarized: 0 }
    const embedded = await embedProgress(goal, deps, db)
    const summarized = await foldIntoSummary(goal, deps, db)
    await goalRepo.markConsolidated(goal.id, startedAt, db)
    return { embedded, summarized }
}
