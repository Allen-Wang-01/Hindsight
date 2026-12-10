// Replays the current conversation as text: each assistant message in order of narration, tool calls and results.
import type { MessageToolCall } from '../../db/schema/index.js'
import type { MessageWithToolCalls } from '../../repositories/messageRepository.js'
import { createEstimator } from '../context.js'
import type { InputItem } from '../spec.js'

export const HISTORY_BUDGET_TOKENS = 200_000

/** Ends that still produced a full reply; anything else is marked as cut short. */
const CLEAN_STOPS = new Set(['model_done', 'max_turns', 'max_tool_calls', 'max_cost', 'max_input_tokens'])

const OMITTED_RESULT = '[result omitted to fit the context]'

export interface HistoryResult {
    items: InputItem[]
    /** Messages included. */
    messages: number
    /** Oldest messages left out entirely. */
    omittedMessages: number
    /** Tool results replaced by a placeholder. */
    omittedResults: number
    estimatedTokens: number
}

export interface RenderHistoryOptions {
    budgetTokens?: number
    estimate?: (items: InputItem[]) => number
}

function stamp(d: Date): string {
    return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

function renderResult(call: MessageToolCall): string {
    const result = call.result
    // A loaded skill's text is in the Skills section from the next run on.
    if (call.name === 'load_skill' && result !== null && typeof result === 'object' && 'content' in result) {
        const { content: _content, ...rest } = result as { content: unknown }
        return `${JSON.stringify(rest)}\n[skill text omitted here: it is in the Skills section]`
    }
    // Dossier text reads better unescaped.
    if (result !== null && typeof result === 'object' && typeof (result as { dossier?: unknown }).dossier === 'string') {
        const { dossier, ...rest } = result as { dossier: string }
        return `${JSON.stringify(rest)}\n${dossier}`
    }
    return JSON.stringify(result)
}

function renderToolCall(call: MessageToolCall, omitResult: boolean): string {
    const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)
    const status = call.ok ? 'ok' : `error ${call.errorCode ?? ''}`.trim()
    const version = call.goalVersion !== null ? ` · dossier version ${call.goalVersion}` : ''
    return [
        `[tool call · ${stamp(call.occurredAt)}] ${call.name} ${args}`,
        `[tool result · ${status}${version}] ${omitResult ? OMITTED_RESULT : renderResult(call)}`,
    ].join('\n')
}

function renderAssistant(message: MessageWithToolCalls, omitted: Set<string>): string {
    const parts: string[] = []
    const turns = message.turns ?? []
    const turnNumbers = new Set([...turns.map((t) => t.turn), ...message.toolCalls.map((c) => c.turn)])

    if (turnNumbers.size === 0) {
        parts.push(message.content)
    }
    for (const turn of [...turnNumbers].sort((a, b) => a - b)) {
        const text = turns.find((t) => t.turn === turn)?.text.trim()
        if (text) parts.push(`[turn ${turn}] ${text}`)
        for (const call of message.toolCalls.filter((c) => c.turn === turn)) {
            parts.push(renderToolCall(call, omitted.has(call.id)))
        }
    }
    if (message.stopReason && !CLEAN_STOPS.has(message.stopReason)) {
        parts.push(`[this reply was cut short: ${message.stopReason}]`)
    }
    return parts.join('\n')
}

function toItem(message: MessageWithToolCalls, omitted: Set<string>): InputItem {
    if (message.role === 'user') {
        return { role: 'user', content: `[sent ${stamp(message.occurredAt)}] ${message.content}` }
    }
    return { role: 'assistant', content: renderAssistant(message, omitted) }
}

function omittedMarker(count: number): InputItem {
    return {
        role: 'developer',
        content: `[${count} earlier message${count === 1 ? '' : 's'} in this conversation omitted to fit the context]`,
    }
}

/**
 * Renders the whole conversation, then shrinks it to the budget: first the oldest tool
 * results become placeholders, then the oldest messages are dropped. The last two
 * messages are never touched.
 */
export function renderHistory(messages: MessageWithToolCalls[], opts: RenderHistoryOptions = {}): HistoryResult {
    const budget = opts.budgetTokens ?? HISTORY_BUDGET_TOKENS
    const estimate = opts.estimate ?? createEstimator().estimate
    const protectedFrom = Math.max(0, messages.length - 2)

    const omitted = new Set<string>()
    const items = messages.map((m) => toItem(m, omitted))
    const tokens = items.map((item) => estimate([item]))
    const total = () => tokens.reduce((sum, n) => sum + n, 0)

    let estimated = total()

    for (let i = 0; i < protectedFrom && estimated > budget; i++) {
        const message = messages[i]!
        for (const call of message.toolCalls) {
            if (estimated <= budget) break
            omitted.add(call.id)
            items[i] = toItem(message, omitted)
            tokens[i] = estimate([items[i]!])
            estimated = total()
        }
    }

    let dropped = 0
    while (dropped < protectedFrom && estimated > budget) {
        estimated -= tokens[dropped]!
        dropped++
    }

    const kept = items.slice(dropped)
    const marker = dropped > 0 ? [omittedMarker(dropped)] : []
    const omittedResults = messages
        .slice(dropped)
        .reduce((n, m) => n + m.toolCalls.filter((c) => omitted.has(c.id)).length, 0)
    return {
        items: [...marker, ...kept],
        messages: kept.length,
        omittedMessages: dropped,
        omittedResults,
        estimatedTokens: estimated + (marker.length > 0 ? estimate(marker) : 0),
    }
}
