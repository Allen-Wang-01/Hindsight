// Goal chat conversations: one user message is one agent run, with history, goals and dossiers as context.
import { randomUUID } from 'node:crypto'
import { pg } from '../db/client.js'
import type { LoadedGoal, MessageTurn, Session, WorkingSetEntry } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import { loadActiveGoals } from '../agent/context/activeGoals.js'
import { loadFeedOrigin } from '../agent/context/feedOrigin.js'
import { loadProposals } from '../agent/context/proposals.js'
import { renderHistory } from '../agent/context/history.js'
import { knownLoadedSkills, renderSkills } from '../agent/context/skills.js'
import { loadUserMemory } from '../agent/context/userMemory.js'
import { addToWorkingSet, refreshWorkingSet, renderWorkingSet } from '../agent/context/workingSet.js'
import { createEstimator } from '../agent/context.js'
import { renderDossier } from '../agent/dossierRender.js'
import type { FaultPlan } from '../agent/faults.js'
import { DEFAULT_MODEL, runAgent } from '../agent/loop.js'
import type {
    AgentClient,
    AgentHooks,
    AgentLogger,
    AgentRunResult,
    ToolCallRecord,
    TurnRecord,
} from '../agent/loop.js'
import { createRunTracer } from '../agent/runTrace.js'
import { buildGoalChatSpec } from '../agent/specs/goalChat.js'
import { createGoalHandlers } from '../agent/tools/goalHandlers.js'
import { createSkillState } from '../agent/tools/skillTools.js'
import { isMemoryWrite } from '../agent/toolEffects.js'
import { memoryJobs, type MemoryJobs } from './memoryUpkeep.js'
import { now } from '../lib/clock.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as messageRepo from '../repositories/messageRepository.js'
import * as sessionGoalRepo from '../repositories/sessionGoalRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { getDossier } from './dossierService.js'
import { getActiveCard, markChatted, reopenChatted } from './feedService.js'
import { TITLE_MAX_CHARS } from './sessionTitleService.js'
import { ConversationRunError, DomainValidationError, NotFoundError, SessionBusyError } from './errors.js'

export interface SendMessageOptions {
    /** Goals to load into the working set of a new session. Ignored when continuing one. */
    preloadGoalIds?: string[]
    /** The feed card a new session is opened from; its goal is preloaded. Ignored when continuing one. */
    suggestionId?: string
    hooks?: AgentHooks
    signal?: AbortSignal
    faults?: FaultPlan | null
    client?: AgentClient
    model?: string
    logger?: AgentLogger
    db?: Db
    /** Write the run to llm_traces. Defaults to true. */
    trace?: boolean
    /** Recorded on trace rows to tell entry points apart. */
    origin?: string
    /** Memory upkeep to notify after the reply is saved; defaults to the BullMQ queues. */
    jobs?: MemoryJobs
}

/** What the run was given before it started; written to the first trace row. */
export interface GoalChatManifest {
    preloaded: {
        preloadedGoals: string[]
        /** The feed card the conversation was opened from. */
        feedCard: string | null
        activeGoals: { ids: string[]; total: number }
        proposals: { pending: string[]; resolved: string[] }
        workingSet: { goalId: string; version: number }[]
        refreshedGoals: string[]
        droppedGoals: string[]
        history: { messages: number; omittedMessages: number; omittedResults: number }
        userMemories: { ids: string[] }
        /** Skills in the Skills section at the start; skills loaded during the run show in their tool calls. */
        skills: { name: string; version: string; via: 'core' | 'session' }[]
        estimatedTokens: {
            systemPrompt: number
            skills: number
            userMemory: number
            history: number
            activeGoals: number
            proposals: number
            feedCard: number
            workingSet: number
            message: number
        }
    }
}

export interface SendMessageResult {
    sessionId: string
    runId: string
    result: AgentRunResult
    manifest: GoalChatManifest
}

/** A message whose session exists and is locked for its run, but whose run has not started. */
export interface PreparedMessage {
    userId: string
    session: Session
    runId: string
    message: string
    preloadGoalIds: string[]
    /** The feed card this message opened the session from. */
    suggestionId: string | null
    /** True when this message created the session. */
    isNewSession: boolean
}

/**
 * Runs one message in a session. A null sessionId starts a new session with this message.
 * Only one run per session at a time; a second one gets SessionBusyError.
 * A run that throws still saves an assistant message (stop_reason 'error'), then throws
 * ConversationRunError with the session and run ids. Errors before that are thrown as they are.
 */
export async function sendMessage(
    userId: string,
    sessionId: string | null,
    text: string,
    opts: SendMessageOptions = {},
): Promise<SendMessageResult> {
    const prepared = await prepareMessage(userId, sessionId, text, opts)
    return runPreparedMessage(prepared, opts)
}

/**
 * Validates the message, then creates the session (null sessionId) or locks the existing one.
 * The caller must follow with runPreparedMessage or discardPreparedMessage to release the lock.
 */
export async function prepareMessage(
    userId: string,
    sessionId: string | null,
    text: string,
    opts: Pick<SendMessageOptions, 'preloadGoalIds' | 'suggestionId' | 'db'> = {},
): Promise<PreparedMessage> {
    const db = opts.db ?? pg
    const message = text.trim()
    if (message.length === 0) throw new DomainValidationError('empty_message', 'Message must not be empty')

    const runId = randomUUID()
    let preloadGoalIds = sessionId === null ? (opts.preloadGoalIds ?? []) : []
    let suggestionId: string | null = null
    if (sessionId === null && opts.suggestionId) {
        // Checked before the session exists, so a bad card leaves nothing behind.
        const card = await getActiveCard(userId, opts.suggestionId, db)
        suggestionId = card.id
        if (card.goalId && !preloadGoalIds.includes(card.goalId)) preloadGoalIds = [...preloadGoalIds, card.goalId]
    }
    const session =
        sessionId === null
            ? await startSession(userId, runId, preloadGoalIds, suggestionId, db)
            : await lockSession(userId, sessionId, runId, db)
    if (suggestionId) await markChatted(userId, suggestionId, db)
    return { userId, session, runId, message, preloadGoalIds, suggestionId, isNewSession: sessionId === null }
}

/** Runs a prepared message and releases the session lock when done. */
export async function runPreparedMessage(
    prepared: PreparedMessage,
    opts: SendMessageOptions = {},
): Promise<SendMessageResult> {
    const db = opts.db ?? pg
    const { userId, session, runId, message, preloadGoalIds } = prepared
    try {
        return await runInSession(userId, session, runId, message, preloadGoalIds, opts, db)
    } finally {
        await sessionRepo.releaseRun(session.id, runId, db)
    }
}

/** Gives up a prepared message without running it: releases the lock and deletes a session it created. */
export async function discardPreparedMessage(prepared: PreparedMessage, db: Db = pg): Promise<void> {
    await sessionRepo.releaseRun(prepared.session.id, prepared.runId, db)
    if (prepared.isNewSession) await sessionRepo.deleteEmpty(prepared.session.id, db)
    if (prepared.suggestionId) await reopenChatted(prepared.userId, prepared.suggestionId, db)
}

/** Renames a conversation. The title is trimmed, non-empty and at most TITLE_MAX_CHARS characters. */
export async function renameSession(userId: string, sessionId: string, title: string, db: Db = pg): Promise<Session> {
    const trimmed = title.trim()
    if (trimmed.length === 0) throw new DomainValidationError('invalid_title', 'title must not be empty')
    if (Array.from(trimmed).length > TITLE_MAX_CHARS) {
        throw new DomainValidationError('invalid_title', `title must be at most ${TITLE_MAX_CHARS} characters`)
    }
    const session = await sessionRepo.rename(userId, sessionId, trimmed, db)
    if (!session) throw new NotFoundError('session', sessionId)
    return session
}

/** Deletes a conversation for good, unless a run is answering in it (SessionBusyError). */
export async function deleteSession(userId: string, sessionId: string, db: Db = pg): Promise<void> {
    const outcome = await sessionRepo.deleteIdle(userId, sessionId, db)
    if (outcome === 'not_found') throw new NotFoundError('session', sessionId)
    if (outcome === 'busy') throw new SessionBusyError(sessionId)
}

async function startSession(
    userId: string,
    runId: string,
    preloadGoalIds: string[],
    originSuggestionId: string | null,
    db: Db,
): Promise<Session> {
    // Checked before the session exists, so a bad id leaves nothing behind.
    let workingSet: WorkingSetEntry[] = []
    for (const goalId of preloadGoalIds) {
        const dossier = await getDossier(userId, goalId, db)
        workingSet = addToWorkingSet(workingSet, {
            goalId,
            version: dossier.version,
            rendered: renderDossier(dossier),
        }).entries
    }
    const session = await sessionRepo.insert({ userId, workingSet, originSuggestionId }, db)
    const at = now()
    await Promise.all([
        sessionRepo.tryAcquireRun(session.id, runId, db),
        sessionGoalRepo.link(session.id, preloadGoalIds.map((goalId) => ({ goalId, source: 'preload' as const, at })), db),
    ])
    return session
}

async function lockSession(userId: string, sessionId: string, runId: string, db: Db): Promise<Session> {
    const session = await sessionRepo.findById(userId, sessionId, db)
    if (!session) throw new NotFoundError('session', sessionId)
    if (!(await sessionRepo.tryAcquireRun(session.id, runId, db))) throw new SessionBusyError(session.id)
    return session
}

async function runInSession(
    userId: string,
    session: Session,
    runId: string,
    message: string,
    preloadGoalIds: string[],
    opts: SendMessageOptions,
    db: Db,
): Promise<SendMessageResult> {
    const model = opts.model ?? DEFAULT_MODEL

    const [priorMessages, refreshed, activeGoals, proposals, userMemory, feedOrigin] = await Promise.all([
        messageRepo.listBySession(session.id, db),
        refreshWorkingSet(userId, session.workingSet, db),
        loadActiveGoals(userId, db),
        loadProposals(userId, session.id, db),
        loadUserMemory(userId, db),
        loadFeedOrigin(userId, session.originSuggestionId, db),
    ])
    const history = renderHistory(priorMessages)
    const workingSetText = renderWorkingSet(refreshed.entries)
    const skills = renderSkills(session.loadedSkills)
    const skillState = createSkillState(knownLoadedSkills(session.loadedSkills))

    const spec = buildGoalChatSpec({
        skillsText: skills.text,
        userMemoryText: userMemory.text,
        history: history.items,
        activeGoalsText: activeGoals.text,
        proposalsText: proposals.text,
        feedOriginText: feedOrigin.text,
        workingSetText,
        userMessage: message,
        sessionId: session.id,
        handlers: createGoalHandlers(db, { skills: skillState }),
    })

    const estimate = createEstimator().estimate
    const manifest: GoalChatManifest = {
        preloaded: {
            preloadedGoals: preloadGoalIds,
            feedCard: feedOrigin.cardId,
            activeGoals: { ids: activeGoals.goals.map((g) => g.goalId), total: activeGoals.totalActive },
            proposals: { pending: proposals.pending.map((p) => p.id), resolved: proposals.resolved.map((p) => p.id) },
            userMemories: { ids: userMemory.memories.map((m) => m.id) },
            skills: skills.skills,
            workingSet: refreshed.entries.map((e) => ({ goalId: e.goalId, version: e.version })),
            refreshedGoals: refreshed.refreshed,
            droppedGoals: refreshed.dropped,
            history: {
                messages: history.messages,
                omittedMessages: history.omittedMessages,
                omittedResults: history.omittedResults,
            },
            estimatedTokens: {
                systemPrompt: estimate(spec.preamble.slice(0, 1)),
                skills: estimate([{ role: 'developer', content: skills.text }]),
                userMemory: estimate([{ role: 'developer', content: userMemory.text }]),
                history: history.estimatedTokens,
                activeGoals: estimate([{ role: 'developer', content: activeGoals.text }]),
                proposals: estimate([{ role: 'developer', content: proposals.text }]),
                feedCard: feedOrigin.text ? estimate([{ role: 'developer', content: feedOrigin.text }]) : 0,
                workingSet: estimate([{ role: 'developer', content: workingSetText }]),
                message: estimate([{ role: 'user', content: message }]),
            },
        },
    }

    // Business time of each tool call, the turns finished so far (for a run that throws),
    // and the narration streamed in the unfinished turn (kept when the run is cancelled).
    const callTimes = new Map<ToolCallRecord, Date>()
    const finishedTurns: TurnRecord[] = []
    let streaming: MessageTurn | null = null
    const hooks: AgentHooks = {
        ...opts.hooks,
        onTurnStart(turn) {
            streaming = { turn, text: '' }
            opts.hooks?.onTurnStart?.(turn)
        },
        onTextDelta(delta) {
            if (streaming) streaming.text += delta
            opts.hooks?.onTextDelta?.(delta)
        },
        onStreamRetry(retry) {
            if (streaming) streaming.text = streaming.text.slice(0, Math.max(0, streaming.text.length - retry.discardedChars))
            opts.hooks?.onStreamRetry?.(retry)
        },
        onToolEnd(call) {
            callTimes.set(call, now())
            opts.hooks?.onToolEnd?.(call)
        },
        onTurnEnd(turn) {
            streaming = null
            finishedTurns.push(turn)
            opts.hooks?.onTurnEnd?.(turn)
        },
    }

    const tracer =
        opts.trace === false
            ? null
            : createRunTracer({
                  spec,
                  runId,
                  model,
                  userId,
                  sessionId: session.id,
                  manifest,
                  faults: opts.faults ?? null,
                  origin: opts.origin ?? 'chat',
                  hooks,
              })

    await messageRepo.insertUserMessage({ sessionId: session.id, content: message, runId, occurredAt: now() }, db)

    const finish = async (turns: TurnRecord[], content: string, stopReason: string, cutOff: MessageTurn | null = null) => {
        const savedTurns: MessageTurn[] = turns.map((t) => ({ turn: t.turn, text: t.text }))
        if (cutOff) savedTurns.push(cutOff)
        const [loaded, workingSet] = await Promise.all([
            loadedGoals(userId, refreshed.entries, turns, db),
            updatedWorkingSet(userId, refreshed.entries, turns, db),
        ])
        await messageRepo.insertAssistantMessage(
            {
                sessionId: session.id,
                content: cutOff ? cutOff.text : content,
                runId,
                turns: savedTurns,
                stopReason,
                loadedGoals: loaded,
                occurredAt: now(),
            },
            toolCallRows(turns, callTimes),
            db,
        )
        await Promise.all([
            sessionRepo.saveRunState(session.id, { workingSet, loadedSkills: [...skillState.loaded] }, db),
            sessionRepo.touch(session.id, now(), db),
        ])

        const jobs = opts.jobs ?? memoryJobs
        const written = turns
            .flatMap((t) => t.toolCalls)
            .filter((c) => c.goal && isMemoryWrite(c.name, c.ok, c.output))
            .map((c) => c.goal!.goalId)
        if (written.length > 0) jobs.goalsChanged(userId, written)
    }

    let result: AgentRunResult
    try {
        result = await runAgent({
            spec,
            runId,
            toolContext: { userId, sessionId: session.id },
            model,
            hooks: tracer?.hooks ?? hooks,
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(opts.faults ? { faults: opts.faults } : {}),
            ...(opts.client ? { client: opts.client } : {}),
            ...(opts.logger ? { logger: opts.logger } : {}),
        })
    } catch (err) {
        await tracer?.fail(err)
        await finish(finishedTurns, '', 'error')
        throw new ConversationRunError(session.id, runId, err)
    }

    await tracer?.finish(result)
    // The loop drops a turn cancelled mid-stream; the reply keeps what the user already saw.
    const cutOff = result.stopReason === 'aborted' ? cutOffTurn(streaming) : null
    await finish(result.turns, result.finalText, result.stopReason, cutOff)
    return { sessionId: session.id, runId, result, manifest }
}

/** The dossiers the reply had: the working set it started with, then those it read (latest version wins). */
async function loadedGoals(
    userId: string,
    workingSet: WorkingSetEntry[],
    turns: TurnRecord[],
    db: Db,
): Promise<LoadedGoal[]> {
    const loaded = new Map<string, { version: number; how: LoadedGoal['how'] }>()
    for (const entry of workingSet) loaded.set(entry.goalId, { version: entry.version, how: 'working_set' })
    for (const call of turns.flatMap((t) => t.toolCalls)) {
        if (call.goal?.version !== undefined) loaded.set(call.goal.goalId, { version: call.goal.version, how: 'read' })
    }
    if (loaded.size === 0) return []
    const titles = new Map((await goalRepo.listByUser(userId, {}, db)).map((g) => [g.id, g.title]))
    return [...loaded].flatMap(([goalId, v]) => {
        const title = titles.get(goalId)
        return title === undefined ? [] : [{ goalId, title, ...v }]
    })
}

/** The unfinished turn's narration, if any was streamed. */
function cutOffTurn(turn: MessageTurn | null): MessageTurn | null {
    return turn && turn.text.trim().length > 0 ? { turn: turn.turn, text: turn.text } : null
}

function toolCallRows(turns: TurnRecord[], callTimes: Map<ToolCallRecord, Date>): messageRepo.NewToolCall[] {
    return turns.flatMap((turn) =>
        turn.toolCalls.map((call, seq) => ({
            turn: turn.turn,
            seq,
            name: call.name,
            arguments: call.arguments,
            result: call.output,
            ok: call.ok,
            errorCode: call.errorCode ?? null,
            goalId: call.goal?.goalId ?? null,
            goalVersion: call.goal?.version ?? null,
            proposalId: call.goal?.proposalId ?? null,
            durationMs: call.durationMs,
            occurredAt: callTimes.get(call) ?? now(),
        })),
    )
}

/**
 * Applies the run's tool calls in order: a dossier read adds the fresh copy; a write moves the goal
 * to most recent (the next run's refresh re-renders it), or loads it if it was not in the set.
 */
async function updatedWorkingSet(
    userId: string,
    entries: WorkingSetEntry[],
    turns: TurnRecord[],
    db: Db,
): Promise<WorkingSetEntry[]> {
    let next = entries
    for (const call of turns.flatMap((t) => t.toolCalls)) {
        const goal = call.goal
        if (!goal) continue
        if (goal.version !== undefined && goal.rendered !== undefined) {
            next = addToWorkingSet(next, { goalId: goal.goalId, version: goal.version, rendered: goal.rendered }).entries
            continue
        }
        const existing = next.find((e) => e.goalId === goal.goalId)
        if (existing) {
            next = addToWorkingSet(next, existing).entries
            continue
        }
        try {
            const dossier = await getDossier(userId, goal.goalId, db)
            next = addToWorkingSet(next, {
                goalId: goal.goalId,
                version: dossier.version,
                rendered: renderDossier(dossier),
            }).entries
        } catch (err) {
            if (!(err instanceof NotFoundError)) throw err
        }
    }
    return next
}
