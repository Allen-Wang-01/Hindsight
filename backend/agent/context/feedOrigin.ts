// The feed card section of the goal chat context: the card a conversation was opened from, if any.
import { pg } from '../../db/client.js'
import type { Suggestion } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import * as suggestionRepo from '../../repositories/suggestionRepository.js'

export interface FeedOriginContext {
    cardId: string | null
    /** Empty when the conversation was not opened from a card. */
    text: string
}

export async function loadFeedOrigin(userId: string, suggestionId: string | null, db: Db = pg): Promise<FeedOriginContext> {
    if (!suggestionId) return { cardId: null, text: '' }
    const card = await suggestionRepo.findById(userId, suggestionId, db)
    if (!card) return { cardId: null, text: '' }
    return { cardId: card.id, text: renderFeedOrigin(card) }
}

export function renderFeedOrigin(card: Pick<Suggestion, 'goalId' | 'title' | 'body' | 'facts' | 'raisedAt'>): string {
    const about = card.goalId ? `, about goal ${card.goalId}` : ''
    return [
        `Opened from a feed card (raised ${card.raisedAt.toISOString().slice(0, 10)}${about}):`,
        `Title: ${card.title}`,
        `Body: ${card.body}`,
        `Facts when raised: ${JSON.stringify(card.facts)}`,
        'The user opened this conversation from this card on their home feed. Pick up what the card offered.',
        'The facts may be out of date; the active goal list and the working set show the current state.',
    ].join('\n')
}
