/**
 * HTTP entry points for goal chat conversations.
 *
 * Sending a message prepares the session (creating it for a first message), then runs
 * the agent in the run registry. The reply is read from the stream endpoint.
 */
import type { Request, Response } from 'express'
import { faultPlanFromRequest, isFaultInjectionEnabled } from '../agent/faults.js'
import type { FaultPlan } from '../agent/faults.js'
import { DEFAULT_MODEL } from '../agent/loop.js'
import type { AgentClient, AgentLogger } from '../agent/loop.js'
import {
    RunLimitError,
    cancelRun,
    checkRunLimits,
    startRun,
    subscribe,
    unsubscribe,
} from '../agent/runRegistry.js'
import type { RunContext } from '../agent/runRegistry.js'
import { GOAL_CHAT_DEADLINE_MS, GOAL_CHAT_TOOL_NAMES } from '../agent/specs/goalChat.js'
import { createSseHooks, doneEvent, failedEvent, runStartedEvent } from '../agent/sseEvents.js'
import type { ToolDescriber } from '../agent/sseEvents.js'
import { describeToolCall, toolLabel } from '../agent/toolDisplay.js'
import { isMemoryWrite } from '../agent/toolEffects.js'
import type { Db } from '../db/types.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as messageRepo from '../repositories/messageRepository.js'
import * as proposalRepo from '../repositories/proposalRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import {
    deleteSession as deleteConversation,
    discardPreparedMessage,
    prepareMessage,
    renameSession as renameConversation,
    runPreparedMessage,
} from '../services/conversationService.js'
import type { PreparedMessage } from '../services/conversationService.js'
import { ConversationRunError, DomainValidationError, NotFoundError, SessionBusyError } from '../services/errors.js'
import { generateTitle, needsReply } from '../services/sessionTitleService.js'
import type { TitleClient } from '../services/sessionTitleService.js'
import { createLogger } from '../utils/logger.js'
import { paramOf, sendServiceError, userIdOf } from './httpHelpers.js'
import { proposalView } from './proposalView.js'

const titleLog = createLogger('session-title')

const GOAL_TOOL_DESCRIBER: ToolDescriber = {
    label: toolLabel,
    describe: (call) =>
        describeToolCall({
            name: call.name,
            arguments: call.arguments,
            result: call.output,
            ok: call.ok,
            errorCode: call.errorCode ?? null,
        }),
}

/** Written to every trace row of runs started here. */
const RUN_ORIGIN = 'web'

const DEFAULT_LIST_LIMIT = 50
const MAX_LIST_LIMIT = 100
const MAX_PRELOAD_GOALS = 5
const MAX_MESSAGE_LENGTH = 20_000

export interface ConversationControllerDeps {
    db?: Db
    client?: AgentClient
    logger?: AgentLogger
    titleClient?: TitleClient
    /** Write runs and titles to llm_traces. Defaults to true. */
    trace?: boolean
}

type Handler = (req: Request, res: Response) => Promise<void>

export interface ConversationController {
    getConfig: Handler
    listSessions: Handler
    getSession: Handler
    renameSession: Handler
    deleteSession: Handler
    sendMessage: Handler
    streamRun: Handler
    cancelRun: Handler
}

interface MessageBody {
    sessionId: string | null
    text: string
    preloadGoalIds: string[]
    suggestionId: string | null
}

/** Returns the parsed body, or an error message. */
function parseMessageBody(body: Record<string, unknown>): MessageBody | string {
    const { sessionId, text, preloadGoalIds, suggestionId } = body
    if (typeof text !== 'string') return 'text must be a string'
    if (text.length > MAX_MESSAGE_LENGTH) return `text must be at most ${MAX_MESSAGE_LENGTH} characters`
    if (sessionId !== undefined && sessionId !== null && (typeof sessionId !== 'string' || sessionId.length === 0)) {
        return 'sessionId must be a non-empty string'
    }
    if (preloadGoalIds !== undefined) {
        if (!Array.isArray(preloadGoalIds) || preloadGoalIds.some((id) => typeof id !== 'string')) {
            return 'preloadGoalIds must be an array of strings'
        }
        if (preloadGoalIds.length > MAX_PRELOAD_GOALS) return `at most ${MAX_PRELOAD_GOALS} preloadGoalIds`
    }
    if (suggestionId !== undefined && suggestionId !== null && (typeof suggestionId !== 'string' || suggestionId.length === 0)) {
        return 'suggestionId must be a non-empty string'
    }
    return {
        sessionId: typeof sessionId === 'string' ? sessionId : null,
        text,
        preloadGoalIds: [...new Set((preloadGoalIds as string[] | undefined) ?? [])],
        suggestionId: typeof suggestionId === 'string' ? suggestionId : null,
    }
}

function parseLimit(raw: unknown): number {
    const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : NaN
    if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIST_LIMIT
    return Math.min(n, MAX_LIST_LIMIT)
}

export function createConversationController(deps: ConversationControllerDeps = {}): ConversationController {
    /** Generates, saves and emits the title. Never rejects. */
    const titleSession = async (prepared: PreparedMessage, ctx: RunContext, reply?: string) => {
        const sessionId = prepared.session.id
        try {
            const title = await generateTitle({
                userId: prepared.userId,
                sessionId,
                firstMessage: prepared.message,
                ...(reply ? { reply } : {}),
                ...(deps.titleClient ? { client: deps.titleClient } : {}),
                ...(deps.trace === false ? { trace: false } : {}),
            })
            if (await sessionRepo.setTitle(sessionId, title, deps.db)) {
                ctx.emit({ type: 'session_title', sessionId, title })
            }
        } catch (err) {
            titleLog.error('title_save_failed', { sessionId, error: err instanceof Error ? err.message : String(err) })
        }
    }

    const executeRun = async (prepared: PreparedMessage, faults: FaultPlan | null, ctx: RunContext) => {
        ctx.emit(runStartedEvent(prepared.runId, prepared.session.id, DEFAULT_MODEL, prepared.session.id))
        // A new session's title runs alongside the reply, unless the first message is too short to go on.
        const titleNow = prepared.isNewSession && !needsReply(prepared.message)
        const pendingTitle = titleNow ? titleSession(prepared, ctx) : null
        let reply: string | undefined
        try {
            const { result } = await runPreparedMessage(prepared, {
                hooks: createSseHooks(ctx.emit, GOAL_TOOL_DESCRIBER),
                signal: ctx.signal,
                faults,
                origin: RUN_ORIGIN,
                ...(deps.db ? { db: deps.db } : {}),
                ...(deps.client ? { client: deps.client } : {}),
                ...(deps.logger ? { logger: deps.logger } : {}),
                ...(deps.trace === false ? { trace: false } : {}),
            })
            reply = result.finalText || undefined
            ctx.emit(doneEvent(result))
        } catch (err) {
            ctx.emit(failedEvent(err instanceof ConversationRunError ? err.cause : err))
        }
        // The stream stays open until the title is out.
        if (pendingTitle) await pendingTitle
        else if (prepared.isNewSession) await titleSession(prepared, ctx, reply)
    }

    return {
        /** GET /api/conversations/config */
        async getConfig(_req, res) {
            res.json({
                model: DEFAULT_MODEL,
                faultInjectionEnabled: isFaultInjectionEnabled(),
                toolNames: GOAL_CHAT_TOOL_NAMES,
            })
        },

        /** GET /api/conversations?q=&limit= */
        async listSessions(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }
            const q = req.query['q']
            const rows = await sessionRepo.listByUser(
                userId,
                { limit: parseLimit(req.query['limit']), ...(typeof q === 'string' ? { query: q } : {}) },
                deps.db,
            )
            res.json({
                sessions: rows.map((s) => ({
                    id: s.id,
                    title: s.title,
                    lastMessageAt: s.lastMessageAt,
                    createdAt: s.createdAt,
                })),
            })
        },

        /** PATCH /api/conversations/:sessionId  Body: { title } */
        async renameSession(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }
            const title = (req.body as { title?: unknown } | undefined)?.title
            if (typeof title !== 'string') {
                res.status(400).json({ error: 'title must be a string' })
                return
            }
            try {
                const session = await renameConversation(userId, paramOf(req, 'sessionId') ?? '', title, deps.db)
                res.json({
                    session: {
                        id: session.id,
                        title: session.title,
                        lastMessageAt: session.lastMessageAt,
                        createdAt: session.createdAt,
                    },
                })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** DELETE /api/conversations/:sessionId: permanent; refused while a run is answering. */
        async deleteSession(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }
            try {
                await deleteConversation(userId, paramOf(req, 'sessionId') ?? '', deps.db)
                res.status(204).end()
            } catch (err) {
                if (err instanceof SessionBusyError) {
                    res.status(409).json({ error: 'This conversation is still replying' })
                    return
                }
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** GET /api/conversations/:sessionId */
        async getSession(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }
            const sessionId = paramOf(req, 'sessionId')
            const session = sessionId ? await sessionRepo.findById(userId, sessionId, deps.db) : undefined
            if (!session) {
                res.status(404).json({ error: 'Conversation not found' })
                return
            }
            const messages = await messageRepo.listBySession(session.id, deps.db)
            const calls = messages.flatMap((m) => m.toolCalls)
            const proposalIds = [...new Set(calls.map((c) => c.proposalId).filter((id): id is string => id !== null))]
            const goalIds = new Set(calls.map((c) => c.goalId).filter((id): id is string => id !== null))
            const [proposals, goals] = await Promise.all([
                proposalRepo.listByIds(userId, proposalIds, deps.db),
                goalIds.size > 0 ? goalRepo.listByUser(userId, {}, deps.db) : Promise.resolve([]),
            ])
            res.json({
                session: {
                    id: session.id,
                    title: session.title,
                    lastMessageAt: session.lastMessageAt,
                    createdAt: session.createdAt,
                    activeRunId: session.activeRunId,
                },
                messages: messages.map((m) => ({
                    id: m.id,
                    role: m.role,
                    content: m.content,
                    runId: m.runId,
                    turns: m.turns,
                    stopReason: m.stopReason,
                    loadedGoals: m.loadedGoals ?? [],
                    occurredAt: m.occurredAt,
                    // Full tool results stay on the server.
                    toolCalls: m.toolCalls.map((c) => ({
                        turn: c.turn,
                        seq: c.seq,
                        name: c.name,
                        arguments: c.arguments,
                        ok: c.ok,
                        errorCode: c.errorCode,
                        goalId: c.goalId,
                        proposalId: c.proposalId,
                        memoryWrite: isMemoryWrite(c.name, c.ok, c.result),
                        durationMs: c.durationMs,
                        display: describeToolCall(c),
                    })),
                })),
                proposals: proposals.map((p) => proposalView(p)),
                goalTitles: Object.fromEntries(goals.filter((g) => goalIds.has(g.id)).map((g) => [g.id, g.title])),
            })
        },

        /**
         * POST /api/conversations/messages
         * Body: { sessionId?, text, preloadGoalIds?, suggestionId?, faults? } → 202 { sessionId, runId, streamUrl }
         */
        async sendMessage(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }

            const body = (req.body ?? {}) as Record<string, unknown>
            const parsed = parseMessageBody(body)
            if (typeof parsed === 'string') {
                res.status(400).json({ error: parsed })
                return
            }
            const faults = faultPlanFromRequest(body['faults'], GOAL_CHAT_TOOL_NAMES)
            if (typeof faults === 'string') {
                res.status(400).json({ error: faults })
                return
            }

            // Checked before the session exists, so a refused first message leaves nothing behind.
            const limit = checkRunLimits(userId)
            if (limit) {
                res.status(429).json({ error: limit.message, scope: limit.scope })
                return
            }

            let prepared: PreparedMessage
            try {
                prepared = await prepareMessage(userId, parsed.sessionId, parsed.text, {
                    preloadGoalIds: parsed.preloadGoalIds,
                    ...(parsed.suggestionId ? { suggestionId: parsed.suggestionId } : {}),
                    ...(deps.db ? { db: deps.db } : {}),
                })
            } catch (err) {
                if (err instanceof DomainValidationError && err.code === 'suggestion_not_active') {
                    res.status(409).json({ error: err.message, code: err.code })
                    return
                }
                if (err instanceof DomainValidationError) {
                    res.status(400).json({ error: err.message, code: err.code })
                    return
                }
                if (err instanceof NotFoundError) {
                    res.status(404).json({ error: err.message, entity: err.entity })
                    return
                }
                if (err instanceof SessionBusyError) {
                    res.status(409).json({ error: 'This conversation is still replying' })
                    return
                }
                throw err
            }

            try {
                startRun({
                    runId: prepared.runId,
                    userId,
                    deadlineMs: GOAL_CHAT_DEADLINE_MS,
                    run: (ctx) => executeRun(prepared, faults, ctx),
                })
            } catch (err) {
                // Another run took the last slot after the check above.
                await discardPreparedMessage(prepared, deps.db)
                if (err instanceof RunLimitError) {
                    res.status(429).json({ error: err.message, scope: err.scope })
                    return
                }
                throw err
            }

            res.status(202).json({
                sessionId: prepared.session.id,
                runId: prepared.runId,
                streamUrl: `/api/conversations/runs/${prepared.runId}/stream`,
            })
        },

        /** GET /api/conversations/runs/:runId/stream */
        async streamRun(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }
            const runId = paramOf(req, 'runId')
            if (!runId) {
                res.status(400).json({ error: 'runId is required' })
                return
            }

            res.setHeader('Content-Type', 'text/event-stream')
            res.setHeader('Cache-Control', 'no-cache')
            res.setHeader('Connection', 'keep-alive')
            res.flushHeaders()

            // Headers are out, so an unknown run is reported as an event.
            if (!subscribe(runId, userId, res)) {
                res.write(`data: ${JSON.stringify({ type: 'failed', message: 'run not found' })}\n\n`)
                res.end()
                return
            }
            req.on('close', () => {
                unsubscribe(runId, res)
            })
        },

        /** DELETE /api/conversations/runs/:runId */
        async cancelRun(req, res) {
            const userId = userIdOf(req)
            if (!userId) {
                res.status(401).json({ error: 'Not authenticated' })
                return
            }
            const runId = paramOf(req, 'runId')
            if (!runId) {
                res.status(400).json({ error: 'runId is required' })
                return
            }
            const outcome = cancelRun(runId, userId)
            if (outcome === 'not_found') {
                res.status(404).json({ error: 'Run not found' })
                return
            }
            res.json({ outcome })
        },
    }
}
