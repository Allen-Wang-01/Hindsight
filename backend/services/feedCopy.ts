// Card wording for the feed: the model writes it in the user's language from facts the rules computed;
// English templates are used when the call fails or the wording drops a number.
import { z } from 'zod'
import { completeText, type TextClient } from '../lib/llmText.js'
import { createLogger } from '../utils/logger.js'

export const FEED_COPY_CALL_SITE = 'feed_copy'
export const FEED_COPY_PROMPT_VERSION = 'feed-copy-v1'
export const FEED_COPY_TIMEOUT_MS = 10_000

const TITLE_MAX = 80
const BODY_MAX = 400
const OPENER_MAX = 200
const RECENT_TEXT_MAX = 300

const log = createLogger('feed-copy')

export type CardFacts = Record<string, string | number | string[]>

export interface CardToWrite {
    kind: string
    facts: CardFacts
}

export interface CardCopy {
    title: string
    body: string
    chatOpener: string
}

/** What each kind means, for the model. */
const KIND_MEANINGS: Record<string, string> = {
    stalled:
        'The goal has had no progress for idleDays days (since = "progress": since the last progress; "created": since it was set up). Offer to plan a short session to restart.',
    goal_overdue: 'The goal passed its due date daysOverdue days ago. Offer to re-plan: a new date or a smaller scope.',
    milestone_overdue:
        'A milestone of the goal passed its due date daysOverdue days ago. Offer to move the date or break the rest into smaller steps.',
    milestone_due_soon:
        'A milestone is due in daysLeft days (0 means today) and still has openTodos open todos. Offer to plan the remaining work.',
    repeated_blocker:
        'The same blocker has come up occurrences times. Offer to look for a different approach together.',
}

const INSTRUCTIONS = [
    'You write short cards for the home feed of a goal assistant. Each card offers something the assistant can do',
    'for the user right now and says why. You get the user\'s recent messages and a JSON list of cards, each with',
    'a ref, a kind, what the kind means, and facts. For each card write:',
    'title: what the assistant offers to do, starting with a verb, at most 60 characters;',
    'body: one or two sentences on why now, using every number in facts written as digits and no other numbers;',
    'chat_opener: the first message the user would send to talk about it, one sentence in the user\'s voice.',
    'Write in the language of the user\'s recent messages. Keep goal, milestone and blocker titles as given.',
    'Reply with only a JSON array: [{"ref": 0, "title": "...", "body": "...", "chat_opener": "..."}].',
].join(' ')

const outputSchema = z.array(
    z.object({
        ref: z.number().int(),
        title: z.string().min(1).max(TITLE_MAX),
        body: z.string().min(1).max(BODY_MAX),
        chat_opener: z.string().min(1).max(OPENER_MAX),
    }),
)

/** English wording from a template. */
export function templateCopy(kind: string, facts: CardFacts): CardCopy {
    const goal = String(facts['goalTitle'] ?? 'this goal')
    const milestone = String(facts['milestoneTitle'] ?? '')
    switch (kind) {
        case 'stalled':
            return {
                title: `Get "${goal}" moving again`,
                body:
                    facts['since'] === 'created'
                        ? `Nothing has been logged in the ${facts['idleDays']} days since you set this goal up. I can plan a short session to get started.`
                        : `No progress in ${facts['idleDays']} days. I can plan a short session to restart.`,
                chatOpener: `Help me get "${goal}" moving again.`,
            }
        case 'goal_overdue':
            return {
                title: `Re-plan "${goal}"`,
                body: `Its due date, ${facts['dueDate']}, passed ${facts['daysOverdue']} days ago. I can help you set a new date or adjust the scope.`,
                chatOpener: `"${goal}" is past its due date. Let's re-plan it.`,
            }
        case 'milestone_overdue':
            return {
                title: `Get "${milestone}" back on track`,
                body: `This milestone of ${goal} was due ${facts['dueDate']}, ${facts['daysOverdue']} days ago. I can help you move the date or break what's left into smaller steps.`,
                chatOpener: `The milestone "${milestone}" is overdue. Let's sort it out.`,
            }
        case 'milestone_due_soon':
            return {
                title: `Finish "${milestone}" on time`,
                body: `${facts['daysLeft'] === 0 ? 'It is due today' : `It is due in ${facts['daysLeft']} days`} and ${facts['openTodos']} todos are still open. I can help you plan the rest.`,
                chatOpener: `Help me plan the rest of "${milestone}".`,
            }
        case 'repeated_blocker':
            return {
                title: `Work through "${facts['blockerTitle']}"`,
                body: `This has come up ${facts['occurrences']} times in ${goal}. I can help you try a different approach.`,
                chatOpener: `"${facts['blockerTitle']}" keeps coming up. Can we work on it?`,
            }
        case 'progress': {
            const weak = Array.isArray(facts['weakPoints']) ? facts['weakPoints'] : []
            return {
                title: `Record your progress on "${goal}"`,
                body: `${String(facts['summary'] ?? '')}${weak.length > 0 ? ` · Weak points: ${weak.join(', ')}` : ''}`,
                chatOpener: `Let's go over what I practised for "${goal}".`,
            }
        }
        default:
            return { title: `Check in on "${goal}"`, body: 'I have a suggestion for this goal.', chatOpener: `Let's talk about "${goal}".` }
    }
}

/** True when every non-zero number in facts appears as digits in the text. */
export function keepsNumbers(text: string, facts: CardFacts): boolean {
    return Object.values(facts).every(
        (v) => typeof v !== 'number' || v === 0 || new RegExp(`(^|\\D)${v}(\\D|$)`).test(text),
    )
}

function parseOutput(raw: string): z.infer<typeof outputSchema> | null {
    const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    try {
        const parsed = outputSchema.safeParse(JSON.parse(text))
        return parsed.success ? parsed.data : null
    } catch {
        return null
    }
}

export interface FeedCopyDeps {
    client?: TextClient
    trace?: boolean
}

/**
 * Wording for new cards, in the order given. One model call for all of them; without recent messages
 * there is no language to follow, so the templates are used.
 */
export async function writeCardCopy(
    userId: string,
    cards: CardToWrite[],
    recentTexts: string[],
    deps: FeedCopyDeps = {},
): Promise<CardCopy[]> {
    const templates = cards.map((c) => templateCopy(c.kind, c.facts))
    if (cards.length === 0 || recentTexts.length === 0) return templates

    const input = JSON.stringify({
        recent_user_messages: recentTexts.map((t) => t.slice(0, RECENT_TEXT_MAX)),
        cards: cards.map((c, ref) => ({ ref, kind: c.kind, meaning: KIND_MEANINGS[c.kind] ?? '', facts: c.facts })),
    })
    let output: z.infer<typeof outputSchema> | null = null
    try {
        const raw = await completeText({
            callSite: FEED_COPY_CALL_SITE,
            promptVersion: FEED_COPY_PROMPT_VERSION,
            instructions: INSTRUCTIONS,
            input,
            userId,
            recordId: userId,
            maxOutputTokens: 1500,
            timeoutMs: FEED_COPY_TIMEOUT_MS,
            ...(deps.client ? { client: deps.client } : {}),
            ...(deps.trace === false ? { trace: false } : {}),
        })
        output = parseOutput(raw)
    } catch (err) {
        log.warn('feed_copy_failed', { error: err instanceof Error ? err.message : String(err) })
        return templates
    }
    if (!output) {
        log.warn('feed_copy_unparsable', {})
        return templates
    }

    return cards.map((card, ref) => {
        const written = output.find((o) => o.ref === ref)
        if (!written || !keepsNumbers(`${written.title} ${written.body}`, card.facts)) return templates[ref]!
        return { title: written.title, body: written.body, chatOpener: written.chat_opener }
    })
}
