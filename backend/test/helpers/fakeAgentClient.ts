// A scripted stand-in for the OpenAI client: each model call replays the next scripted turn.
import type OpenAI from 'openai'
import type { AgentClient } from '../../agent/loop.js'

type StreamEvent = OpenAI.Responses.ResponseStreamEvent
type Request = OpenAI.Responses.ResponseCreateParamsStreaming

export interface ScriptedTurn {
    /** Narration for the turn. */
    text?: string
    /** Tool calls the model asks for this turn. */
    calls?: { name: string; args: Record<string, unknown> }[]
    /** Called after the turn's events, before the stream ends (e.g. to abort). */
    then?: () => void
    /** Thrown when the request is opened, before any event. */
    failToOpen?: Error
}

export interface FakeAgentClient {
    client: AgentClient
    /** Every request the loop sent, in order. */
    requests: Request[]
}

export function createFakeAgentClient(turns: ScriptedTurn[]): FakeAgentClient {
    const requests: Request[] = []
    let index = 0
    const client: AgentClient = {
        responses: {
            create: async (request) => {
                requests.push(request)
                const turn = turns[index++]
                if (!turn) throw new Error('fake client ran out of scripted turns')
                if (turn.failToOpen) throw turn.failToOpen
                const output: Record<string, unknown>[] = []
                if (turn.text) output.push({ type: 'message', content: [{ type: 'output_text', text: turn.text }] })
                for (const [i, call] of (turn.calls ?? []).entries()) {
                    output.push({
                        type: 'function_call',
                        call_id: `call_${index}_${i}`,
                        name: call.name,
                        arguments: JSON.stringify(call.args),
                    })
                }
                const events = [
                    ...(turn.text ? [{ type: 'response.output_text.delta', delta: turn.text }] : []),
                    { type: 'response.completed', response: { output } },
                ] as unknown as StreamEvent[]
                return (async function* () {
                    for (const event of events) yield event
                    turn.then?.()
                })()
            },
        },
    }
    return { client, requests }
}

/** The text of every message in a request's input, joined. */
export function requestText(request: Request | undefined): string {
    const input = (request?.input ?? []) as { content?: unknown }[]
    return input.map((item) => (typeof item.content === 'string' ? item.content : JSON.stringify(item))).join('\n\n')
}
