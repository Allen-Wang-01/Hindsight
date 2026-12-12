import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { conversationKeys, runStreamUrl } from '../api/conversations'
import { goalKeys } from '../api/goals'
import { trackingKeys } from '../api/tracking'
import { feedKeys } from '../api/feed'
import { userMemoryKeys } from '../api/userMemory'
import type { ConversationDetail, ConversationSummary, ToolDisplay } from '../types/api'
import type { ConversationStreamEvent, StopReason, StreamToolCall } from '../types/stream'

export interface LiveToolCall extends StreamToolCall {
    display: ToolDisplay | null
}

export interface LiveTurn {
    turn: number
    text: string
    toolCalls: LiveToolCall[]
    /** The label of the tool running right now, if any. */
    runningTool: string | null
}

export type LiveStatus = 'idle' | 'streaming' | 'done' | 'failed'

export interface LiveReply {
    status: LiveStatus
    turns: LiveTurn[]
    stopReason: StopReason | null
    error: string | null
}

const IDLE: LiveReply = { status: 'idle', turns: [], stopReason: null, error: null }
const STARTING: LiveReply = { ...IDLE, status: 'streaming' }

/** The server reports an unknown or expired run this way. */
const RUN_NOT_FOUND = 'run not found'

function updateTurn(turns: LiveTurn[], turn: number, update: (t: LiveTurn) => LiveTurn): LiveTurn[] {
    const exists = turns.some((t) => t.turn === turn)
    const list = exists ? turns : [...turns, { turn, text: '', toolCalls: [], runningTool: null }]
    return list.map((t) => (t.turn === turn ? update(t) : t))
}

function applyEvent(reply: LiveReply, event: ConversationStreamEvent): LiveReply {
    switch (event.type) {
        case 'turn_start':
            return { ...reply, turns: updateTurn(reply.turns, event.turn, (t) => t) }
        case 'reasoning_delta':
            return { ...reply, turns: updateTurn(reply.turns, event.turn, (t) => ({ ...t, text: t.text + event.delta })) }
        case 'stream_retry':
            return {
                ...reply,
                turns: updateTurn(reply.turns, event.turn, (t) => ({
                    ...t,
                    text: t.text.slice(0, Math.max(0, t.text.length - event.discardedChars)),
                })),
            }
        case 'tool_start':
            return {
                ...reply,
                turns: updateTurn(reply.turns, event.turn, (t) => ({ ...t, runningTool: event.label ?? event.name })),
            }
        case 'tool_end':
            return {
                ...reply,
                turns: updateTurn(reply.turns, event.turn, (t) => ({
                    ...t,
                    runningTool: null,
                    toolCalls: [...t.toolCalls, { ...event.call, display: event.display ?? null }],
                })),
            }
        case 'turn_end':
            return {
                ...reply,
                turns: updateTurn(reply.turns, event.turn.turn, (t) => ({ ...t, text: event.turn.text, runningTool: null })),
            }
        case 'done':
            return { ...reply, status: 'done', stopReason: event.stopReason }
        case 'failed':
            return { ...reply, status: 'failed', error: event.message }
        default:
            return reply
    }
}

/**
 * Follows one run's stream and accumulates the reply as it arrives. When the run ends,
 * the conversation, goals and tracking data are refetched.
 */
export function useConversationStream(sessionId: string, runId: string | null): LiveReply {
    const queryClient = useQueryClient()
    // Tagged with its run, so a new runId never shows the previous run's reply.
    const [state, setState] = useState<{ runId: string | null; reply: LiveReply }>({ runId: null, reply: IDLE })

    useEffect(() => {
        if (!runId) return
        const setReply = (update: LiveReply | ((current: LiveReply) => LiveReply)) =>
            setState((current) => ({
                runId,
                reply: typeof update === 'function' ? update(current.runId === runId ? current.reply : STARTING) : update,
            }))
        setReply(STARTING)

        let finished = false
        const refreshAll = () => {
            void queryClient.invalidateQueries({ queryKey: conversationKeys.detail(sessionId) })
            void queryClient.invalidateQueries({ queryKey: conversationKeys.all })
            void queryClient.invalidateQueries({ queryKey: goalKeys.all })
            void queryClient.invalidateQueries({ queryKey: trackingKeys.all })
            void queryClient.invalidateQueries({ queryKey: feedKeys.all })
            void queryClient.invalidateQueries({ queryKey: userMemoryKeys.all })
        }

        const setTitle = (title: string) => {
            queryClient.setQueriesData<ConversationSummary[]>({ queryKey: ['conversations', 'list'] }, (list) =>
                list?.map((s) => (s.id === sessionId ? { ...s, title } : s)),
            )
            queryClient.setQueryData<ConversationDetail>(conversationKeys.detail(sessionId), (detail) =>
                detail ? { ...detail, session: { ...detail.session, title } } : detail,
            )
        }

        const source = new EventSource(runStreamUrl(runId), { withCredentials: true })

        source.onmessage = (message) => {
            let event: ConversationStreamEvent
            try {
                event = JSON.parse(message.data) as ConversationStreamEvent
            } catch {
                return
            }
            if (event.type === 'session_title') {
                setTitle(event.title)
                return
            }
            if (event.type === 'failed' && event.message === RUN_NOT_FOUND) {
                // The run is over or gone; what was saved is in the conversation.
                finished = true
                setReply(IDLE)
                refreshAll()
                return
            }
            setReply((current) => applyEvent(current, event))
            if (event.type === 'done' || event.type === 'failed') {
                finished = true
                refreshAll()
            }
        }

        // The server ends the stream after the run (and the title), which arrives here.
        // Reconnecting would replay the whole run, so the stream is always closed.
        source.onerror = () => {
            source.close()
            if (!finished) {
                setReply((current) => ({ ...current, status: 'failed', error: 'Lost connection to the reply.' }))
                refreshAll()
            }
        }

        return () => source.close()
    }, [queryClient, sessionId, runId])

    if (!runId) return IDLE
    return state.runId === runId ? state.reply : STARTING
}
