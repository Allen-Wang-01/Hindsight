// search_history: semantic search over the user's progress entries and conversation summaries.
import type { Db } from '../../db/types.js'
import { embedTexts, type EmbedTexts } from '../../lib/embedTexts.js'
import * as evidenceRepo from '../../repositories/evidenceRepository.js'
import * as goalRepo from '../../repositories/goalRepository.js'
import * as sessionRepo from '../../repositories/sessionRepository.js'
import { getGoal } from '../../services/goalService.js'
import type { Relatedness, RetrievalHit, ToolOutcome } from './types.js'

export const HISTORY_SEARCH_CALL_SITE = 'embedding_search_history'
export const HISTORY_SEARCH_LIMIT = 8
/** Below this similarity a row is not a hit. Starting values for text-embedding-3-large; tune on real traces. */
export const HISTORY_MATCH_FLOOR = 0.3
export const HISTORY_STRONG_AT = 0.5

export interface HistoryHit {
    kind: 'progress' | 'conversation'
    date: string
    summary: string
    relatedness: Relatedness
    goal_id: string | null
    goal_title: string | null
    session_id: string | null
    session_title: string | null
}

export interface HistorySearchArgs {
    query: string
    goal_id?: string | undefined
}

function relatednessOf(similarity: number): Relatedness {
    return similarity >= HISTORY_STRONG_AT ? 'strong' : 'weak'
}

const EMPTY_NOTE = 'Nothing found. That is an answer: tell the user you have no record of it rather than guessing.'

/** Scores go to the trace only; the model sees relatedness. */
export async function searchHistory(
    userId: string,
    args: HistorySearchArgs,
    ctx: { db: Db; sessionId?: string | undefined; embed?: EmbedTexts | undefined },
): Promise<ToolOutcome> {
    // Throws NotFoundError for an unknown or someone else's goal.
    if (args.goal_id) await getGoal(userId, args.goal_id, ctx.db)

    const [vector] = await (ctx.embed ?? embedTexts)([args.query], { callSite: HISTORY_SEARCH_CALL_SITE, userId })
    const rows = await evidenceRepo.search(
        userId,
        vector!,
        {
            limit: HISTORY_SEARCH_LIMIT,
            minSimilarity: HISTORY_MATCH_FLOOR,
            ...(args.goal_id ? { goalId: args.goal_id } : {}),
            ...(ctx.sessionId ? { excludeSessionId: ctx.sessionId } : {}),
        },
        ctx.db,
    )

    const goalIds = new Set(rows.map((r) => r.goalId).filter((id) => id !== null))
    const goalTitles = new Map(
        goalIds.size > 0
            ? (await goalRepo.listByUser(userId, {}, ctx.db)).filter((g) => goalIds.has(g.id)).map((g) => [g.id, g.title])
            : [],
    )
    const sessionIds = rows.map((r) => r.sessionId).filter((id) => id !== null)
    const sessionTitles =
        sessionIds.length > 0 ? await sessionRepo.listTitles(userId, sessionIds, ctx.db) : new Map<string, string | null>()

    const results: HistoryHit[] = rows.map((r) => ({
        kind: r.kind === 'session_summary' ? 'conversation' : 'progress',
        date: r.occurredAt.toISOString().slice(0, 10),
        summary: r.content,
        relatedness: relatednessOf(r.similarity),
        goal_id: r.goalId,
        goal_title: r.goalId ? (goalTitles.get(r.goalId) ?? null) : null,
        session_id: r.sessionId,
        session_title: r.sessionId ? (sessionTitles.get(r.sessionId) ?? null) : null,
    }))
    const hits: RetrievalHit[] = rows.map((r) => ({
        record_id: r.sourceId,
        similarity: r.similarity,
        relatedness: relatednessOf(r.similarity),
    }))

    return {
        result: {
            query: args.query,
            count: results.length,
            results,
            ...(results.length === 0 ? { note: EMPTY_NOTE } : {}),
        },
        hits,
        meta: { count: results.length },
    }
}
