// Progress inferred from a quiet conversation: links the conversation to the goals it was about, and
// offers each inferred progress entry as a feed card, written only when the user confirms it.
import type { Goal, Session, SuggestionAction } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { now } from '../lib/clock.js'
import * as sessionGoalRepo from '../repositories/sessionGoalRepository.js'
import * as suggestionRepo from '../repositories/suggestionRepository.js'
import { templateCopy } from './feedCopy.js'

export const EXTRACTION_KIND = 'progress'

/** One goal's inferred progress, as the summary model returned it. */
export interface ProgressCandidate {
    goalId: string
    summary: string
    weakPoints: string[]
    cardTitle?: string | undefined
    cardBody?: string | undefined
    chatOpener?: string | undefined
}

export interface ExtractionInput {
    goalIds: string[]
    progress: ProgressCandidate[]
}

export interface ExtractionResult {
    /** Goals newly or again linked to the conversation as inferred. */
    linkedGoals: number
    /** Cards added or refreshed. */
    cards: number
}

export function extractionKey(sessionId: string, goalId: string): string {
    return `extraction:${sessionId}:${goalId}`
}

/**
 * Keeps only active goals, and no progress for goals the conversation already recorded progress on.
 * An open card from an earlier pass over the same conversation is refreshed; a handled one is left alone.
 */
export async function saveExtraction(
    userId: string,
    session: Pick<Session, 'id' | 'lastMessageAt'>,
    input: ExtractionInput,
    context: { activeGoals: Pick<Goal, 'id' | 'title'>[]; recordedGoalIds: string[] },
    db: Db,
): Promise<ExtractionResult> {
    const titles = new Map(context.activeGoals.map((g) => [g.id, g.title]))
    const recorded = new Set(context.recordedGoalIds)
    const linkAt = session.lastMessageAt ?? now()

    const goalIds = [...new Set([...input.goalIds, ...input.progress.map((p) => p.goalId)])].filter((id) => titles.has(id))
    await sessionGoalRepo.link(session.id, goalIds.map((goalId) => ({ goalId, source: 'inferred' as const, at: linkAt })), db)

    const seen = new Set<string>()
    const candidates = input.progress.filter((p) => {
        if (!titles.has(p.goalId) || recorded.has(p.goalId) || seen.has(p.goalId)) return false
        seen.add(p.goalId)
        return true
    })
    if (candidates.length === 0) return { linkedGoals: goalIds.length, cards: 0 }

    const existing = new Map(
        (await suggestionRepo.findByDedupeKeys(userId, candidates.map((c) => extractionKey(session.id, c.goalId)), db)).map(
            (card) => [card.dedupeKey, card],
        ),
    )
    const at = now()
    let cards = 0
    const inserts = []
    for (const c of candidates) {
        const goalTitle = titles.get(c.goalId)!
        const facts = { goalTitle, summary: c.summary, weakPoints: c.weakPoints }
        const fallback = templateCopy(EXTRACTION_KIND, facts)
        const content = {
            title: c.cardTitle?.trim() || fallback.title,
            body: c.cardBody?.trim() || fallback.body,
            chatOpener: c.chatOpener?.trim() || fallback.chatOpener,
            facts,
            basis: { sessionIds: [session.id] },
            actions: [{ op: 'record_progress', summary: c.summary } satisfies SuggestionAction],
        }
        const key = extractionKey(session.id, c.goalId)
        const card = existing.get(key)
        if (!card) {
            inserts.push({
                userId,
                goalId: c.goalId,
                source: 'extraction' as const,
                kind: EXTRACTION_KIND,
                dedupeKey: key,
                sourceSessionId: session.id,
                raisedAt: at,
                ...content,
            })
        } else if (card.status === 'active' || card.status === 'snoozed') {
            await suggestionRepo.updateIfStatus(userId, card.id, ['active', 'snoozed'], content, db)
            cards++
        }
    }
    cards += (await suggestionRepo.insertMany(inserts, db)).length
    return { linkedGoals: goalIds.length, cards }
}
