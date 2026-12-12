// The home feed: raises rule cards when the feed is read, retires cards whose situation is over,
// and applies the limits on how many cards the user sees.
import { pg } from '../db/client.js'
import type { DismissReason, Suggestion, SuggestionSource } from '../db/schema/index.js'
import { DISMISS_REASONS } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { toUtcDateString } from '../domain/dates.js'
import { computeRuleCards, type RuleCard } from '../domain/feedRules.js'
import { now } from '../lib/clock.js'
import * as blockerRepo from '../repositories/blockerRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as messageRepo from '../repositories/messageRepository.js'
import * as milestoneRepo from '../repositories/milestoneRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as suggestionRepo from '../repositories/suggestionRepository.js'
import * as todoRepo from '../repositories/todoRepository.js'
import { groupByGoal } from './dossierService.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import { writeCardCopy, type FeedCopyDeps } from './feedCopy.js'
import { describeAction, executeActions, type ExecuteOutcome } from './suggestionActions.js'

export const FEED_MAX_CARDS = 5
export const FEED_MAX_CARDS_PER_GOAL = 2
/** New cards raised per day (business time, UTC day). */
export const DAILY_NEW_CARDS = 3
export const SNOOZE_DAYS = 3
/** Extraction and reflection cards expire after this many days. */
export const CARD_TTL_DAYS = 7
/** A kind dismissed as not relevant this many times within the window is paused. */
export const KIND_PAUSE_DISMISSALS = 3
export const KIND_PAUSE_WINDOW_DAYS = 30
export const KIND_PAUSE_DAYS = 14
export const DISMISS_NOTE_MAX = 300
/** Recent user messages given to the wording model to pick the language. */
const RECENT_TEXTS = 5

const DAY_MS = 86_400_000

/** Lower comes first: overdue, then stalled, due soon, blockers, then cards from conversations and reflection. */
const KIND_PRIORITY: Record<string, number> = {
    goal_overdue: 0,
    milestone_overdue: 0,
    stalled: 1,
    milestone_due_soon: 2,
    repeated_blocker: 3,
}
const SOURCE_PRIORITY: Record<SuggestionSource, number> = { rule: 0, extraction: 4, reflection: 5 }

function priorityOf(card: Pick<Suggestion, 'source' | 'kind'>): number {
    return card.source === 'rule' ? (KIND_PRIORITY[card.kind] ?? 3) : SOURCE_PRIORITY[card.source]
}

export interface FeedCardView {
    id: string
    source: SuggestionSource
    kind: string
    goal: { id: string; title: string } | null
    title: string
    body: string
    facts: Record<string, unknown>
    chatOpener: string | null
    /** One readable line per "Do it" action; null when the card has none. */
    actions: string[] | null
    raisedAt: string
}

export interface FeedDeps extends FeedCopyDeps {
    db?: Db
}

function startOfUtcDay(at: Date): Date {
    return new Date(`${toUtcDateString(at)}T00:00:00Z`)
}

/** Kinds the user dismissed as not relevant often enough recently to pause. */
function pausedKinds(dismissals: { kind: string; resolvedAt: Date | null }[], at: Date): Set<string> {
    const byKind = new Map<string, Date[]>()
    for (const d of dismissals) {
        if (!d.resolvedAt) continue
        byKind.set(d.kind, [...(byKind.get(d.kind) ?? []), d.resolvedAt])
    }
    const paused = new Set<string>()
    for (const [kind, times] of byKind) {
        const latest = Math.max(...times.map((t) => t.getTime()))
        if (times.length >= KIND_PAUSE_DISMISSALS && at.getTime() - latest < KIND_PAUSE_DAYS * DAY_MS) paused.add(kind)
    }
    return paused
}

export interface RaiseAllowance {
    /** New cards that may still be raised today. */
    room: number
    /** Kinds not to raise now. */
    paused: Set<string>
}

/** How many cards may still be raised today, and which kinds are paused. Rule cards and reflection share it. */
export async function raiseAllowance(userId: string, at: Date, db: Db = pg): Promise<RaiseAllowance> {
    const [raisedToday, dismissals] = await Promise.all([
        suggestionRepo.countRaisedSince(userId, startOfUtcDay(at), db),
        suggestionRepo.listDismissedSince(userId, 'not_relevant', new Date(at.getTime() - KIND_PAUSE_WINDOW_DAYS * DAY_MS), db),
    ])
    return { room: Math.max(0, DAILY_NEW_CARDS - raisedToday), paused: pausedKinds(dismissals, at) }
}

/** Highest priority first, newest first within a priority; at most 2 per goal and 5 in all. */
export function pickVisible<T extends Pick<Suggestion, 'source' | 'kind' | 'goalId' | 'raisedAt'>>(cards: T[]): T[] {
    const sorted = [...cards].sort(
        (a, b) => priorityOf(a) - priorityOf(b) || b.raisedAt.getTime() - a.raisedAt.getTime(),
    )
    const perGoal = new Map<string, number>()
    const visible: T[] = []
    for (const card of sorted) {
        if (visible.length >= FEED_MAX_CARDS) break
        if (card.goalId) {
            const n = perGoal.get(card.goalId) ?? 0
            if (n >= FEED_MAX_CARDS_PER_GOAL) continue
            perGoal.set(card.goalId, n + 1)
        }
        visible.push(card)
    }
    return visible
}

/**
 * The cards to show now. Raises rule cards that apply and are new (within the daily limit), retires
 * open cards whose situation is over or whose goal is no longer active, expires old non-rule cards
 * and brings back snoozed cards whose time is up.
 */
export async function listFeed(userId: string, deps: FeedDeps = {}): Promise<FeedCardView[]> {
    const db = deps.db ?? pg
    const at = now()

    const [goals, openCards, allowance] = await Promise.all([
        goalRepo.listByUser(userId, { lifecycle: 'active' }, db),
        suggestionRepo.listOpenByUser(userId, db),
        raiseAllowance(userId, at, db),
    ])
    const ids = goals.map((g) => g.id)
    const [milestones, openTodos, openBlockers, lastProgress] = await Promise.all([
        milestoneRepo.listByGoalIds(ids, db),
        todoRepo.listByGoalIds(ids, { status: 'open' }, db),
        blockerRepo.listByGoalIds(ids, { status: 'open' }, db),
        progressRepo.lastOccurredAtByGoalIds(ids, db),
    ])
    const milestonesOf = groupByGoal(milestones)
    const todosOf = groupByGoal(openTodos)
    const blockersOf = groupByGoal(openBlockers)
    const ruleCards = computeRuleCards(
        goals.map((goal) => ({
            goal,
            milestones: milestonesOf.get(goal.id) ?? [],
            openTodos: todosOf.get(goal.id) ?? [],
            openBlockers: blockersOf.get(goal.id) ?? [],
            lastProgressAt: lastProgress.get(goal.id) ?? null,
        })),
        at,
    )

    // Retire, expire and wake open cards.
    const goalTitles = new Map(goals.map((g) => [g.id, g.title]))
    const currentKeys = new Set(ruleCards.map((c) => c.dedupeKey))
    const expiresBefore = at.getTime() - CARD_TTL_DAYS * DAY_MS
    const resolved: string[] = []
    const expired: string[] = []
    const woken: string[] = []
    const stillOpen: Suggestion[] = []
    for (const card of openCards) {
        if ((card.source === 'rule' && !currentKeys.has(card.dedupeKey)) || (card.goalId && !goalTitles.has(card.goalId))) {
            resolved.push(card.id)
        } else if (card.source !== 'rule' && card.raisedAt.getTime() < expiresBefore) {
            expired.push(card.id)
        } else if (card.status === 'snoozed' && card.snoozedUntil && card.snoozedUntil <= at) {
            woken.push(card.id)
            stillOpen.push({ ...card, status: 'active', snoozedUntil: null })
        } else {
            stillOpen.push(card)
        }
    }

    // Raise new rule cards, highest priority first, within today's limit and outside paused kinds.
    const openKeys = new Set(openCards.map((c) => c.dedupeKey))
    const unseen = ruleCards.filter((c) => !openKeys.has(c.dedupeKey))
    const existing = await suggestionRepo.findExistingKeys(userId, unseen.map((c) => c.dedupeKey), db)
    const toRaise: RuleCard[] = unseen
        .filter((c) => !existing.has(c.dedupeKey) && !allowance.paused.has(c.kind))
        .sort((a, b) => (KIND_PRIORITY[a.kind] ?? 3) - (KIND_PRIORITY[b.kind] ?? 3))
        .slice(0, allowance.room)

    let inserted: Suggestion[] = []
    if (toRaise.length > 0) {
        const recentTexts = await messageRepo.listRecentUserTextsByUser(userId, RECENT_TEXTS, db)
        const copy = await writeCardCopy(userId, toRaise, recentTexts, deps)
        inserted = await suggestionRepo.insertMany(
            toRaise.map((card, i) => ({
                userId,
                goalId: card.goalId,
                source: 'rule' as const,
                kind: card.kind,
                dedupeKey: card.dedupeKey,
                title: copy[i]!.title,
                body: copy[i]!.body,
                chatOpener: copy[i]!.chatOpener,
                facts: card.facts,
                basis: card.basis,
                raisedAt: at,
            })),
            db,
        )
    }

    await Promise.all([
        suggestionRepo.updateMany(userId, resolved, { status: 'resolved', resolvedAt: at }, db),
        suggestionRepo.updateMany(userId, expired, { status: 'expired', resolvedAt: at }, db),
        suggestionRepo.updateMany(userId, woken, { status: 'active', snoozedUntil: null }, db),
    ])

    const active = [...stillOpen, ...inserted].filter((c) => c.status === 'active')
    return pickVisible(active).map((card) => ({
        id: card.id,
        source: card.source,
        kind: card.kind,
        goal: card.goalId ? { id: card.goalId, title: goalTitles.get(card.goalId) ?? '' } : null,
        title: card.title,
        body: card.body,
        facts: card.facts,
        chatOpener: card.chatOpener,
        actions: card.actions && card.actions.length > 0 ? card.actions.map(describeAction) : null,
        raisedAt: card.raisedAt.toISOString(),
    }))
}

export interface DismissInput {
    reason?: unknown
    note?: unknown
}

/** "Not now" snoozes the card for 3 days; any other answer, or none, dismisses it for good. */
export async function dismiss(
    userId: string,
    suggestionId: string,
    input: DismissInput,
    deps: { db?: Db } = {},
): Promise<{ id: string; status: 'snoozed' | 'dismissed' }> {
    const db = deps.db ?? pg
    const reason = input.reason ?? null
    if (reason !== null && !DISMISS_REASONS.includes(reason as DismissReason)) {
        throw new DomainValidationError('invalid_content', `reason must be one of ${DISMISS_REASONS.join(', ')}`)
    }
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
        throw new DomainValidationError('invalid_content', 'note must be a string')
    }
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null
    if (note && [...note].length > DISMISS_NOTE_MAX) {
        throw new DomainValidationError('content_too_long', `note is longer than ${DISMISS_NOTE_MAX} characters`)
    }

    const at = now()
    const updated =
        reason === 'not_now'
            ? await suggestionRepo.updateIfStatus(
                  userId,
                  suggestionId,
                  ['active'],
                  {
                      status: 'snoozed',
                      snoozedUntil: new Date(at.getTime() + SNOOZE_DAYS * DAY_MS),
                      dismissReason: 'not_now',
                      dismissNote: note,
                  },
                  db,
              )
            : await suggestionRepo.updateIfStatus(
                  userId,
                  suggestionId,
                  ['active', 'snoozed'],
                  { status: 'dismissed', dismissReason: reason as DismissReason | null, dismissNote: note, resolvedAt: at },
                  db,
              )
    if (updated) return { id: updated.id, status: updated.status as 'snoozed' | 'dismissed' }

    const card = await suggestionRepo.findById(userId, suggestionId, db)
    if (!card) throw new NotFoundError('suggestion', suggestionId)
    throw new DomainValidationError('suggestion_not_active', `The card is ${card.status}`)
}

/** An active card of the user, or NotFoundError / suggestion_not_active. */
export async function getActiveCard(userId: string, suggestionId: string, db: Db = pg): Promise<Suggestion> {
    const card = await suggestionRepo.findById(userId, suggestionId, db)
    if (!card) throw new NotFoundError('suggestion', suggestionId)
    if (card.status !== 'active') throw new DomainValidationError('suggestion_not_active', `The card is ${card.status}`)
    return card
}

/** Opening a chat from a card counts as taking it up: the card leaves the feed. */
export async function markChatted(userId: string, suggestionId: string, db: Db = pg): Promise<void> {
    await suggestionRepo.updateIfStatus(userId, suggestionId, ['active'], { status: 'chatted', resolvedAt: now() }, db)
}

/** Puts a card back in the feed when the chat opened from it never ran. */
export async function reopenChatted(userId: string, suggestionId: string, db: Db = pg): Promise<void> {
    await suggestionRepo.updateIfStatus(userId, suggestionId, ['chatted'], { status: 'active', resolvedAt: null }, db)
}

export type ExecuteResult = ExecuteOutcome & { id: string; goalId: string }

/**
 * Runs the card's actions. The card is claimed first, so a second click cannot run them again; it ends
 * executed, or stale when the goal changed since the card was made.
 */
export async function execute(userId: string, suggestionId: string, deps: { db?: Db } = {}): Promise<ExecuteResult> {
    const db = deps.db ?? pg
    const card = await getActiveCard(userId, suggestionId, db)
    if (!card.goalId || !card.actions || card.actions.length === 0) {
        throw new DomainValidationError('suggestion_no_actions', 'The card has nothing to run')
    }
    const at = now()
    const claimed = await suggestionRepo.updateIfStatus(userId, card.id, ['active'], { status: 'executed', resolvedAt: at }, db)
    if (!claimed) throw new DomainValidationError('suggestion_not_active', 'The card was already handled')

    const source = card.sourceSessionId
        ? { suggestionId: card.id, sessionId: card.sourceSessionId }
        : { suggestionId: card.id }
    let outcome: ExecuteOutcome
    try {
        outcome = await executeActions(userId, card.goalId, card.actions, source, db)
    } catch (err) {
        await suggestionRepo.updateMany(userId, [card.id], { status: 'active', resolvedAt: null }, db)
        throw err
    }
    if (outcome.outcome === 'stale') {
        await suggestionRepo.updateMany(userId, [card.id], { status: 'stale' }, db)
    }
    return { ...outcome, id: card.id, goalId: card.goalId }
}

