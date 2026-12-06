// Events on a goal chat run's SSE stream. Mirrors backend/agent/sseEvents.ts.
import type { ToolDisplay } from './api'

export type StopReason =
    | 'model_done'
    | 'max_turns'
    | 'max_tool_calls'
    | 'max_cost'
    | 'max_input_tokens'
    | 'incomplete'
    | 'aborted'

/** The fields of a finished tool call the chat page uses. */
export interface StreamToolCall {
    turn: number
    callId: string
    name: string
    arguments: unknown
    ok: boolean
    errorCode?: string
    durationMs: number
    goal?: { goalId: string }
}

export type ConversationStreamEvent =
    | { type: 'run_started'; runId: string; inputId: string; model: string; sessionId?: string }
    | { type: 'turn_start'; turn: number }
    | { type: 'reasoning_delta'; turn: number; delta: string }
    | { type: 'tool_start'; turn: number; name: string; label?: string }
    | { type: 'tool_end'; turn: number; call: StreamToolCall; display?: ToolDisplay }
    | { type: 'stream_retry'; turn: number; attempt: number; reason: string; delayMs: number; discardedChars: number }
    | { type: 'turn_end'; turn: { turn: number; text: string } }
    | { type: 'done'; stopReason: StopReason; stopDetail: string | null }
    | { type: 'failed'; message: string }
    | { type: 'session_title'; sessionId: string; title: string }
