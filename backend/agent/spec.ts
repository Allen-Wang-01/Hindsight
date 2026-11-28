import type OpenAI from 'openai'
import type { AgentBudget } from './loop.js'
import type { ToolHandler } from './tools/types.js'

/** Items the Responses API accepts as conversation input. */
export type InputItem = OpenAI.Responses.ResponseInputItem

/** Everything that makes one kind of agent run differ from another. Built per run. */
export interface AgentSpec {
    name: string
    /** `call_site` on every trace row the run writes. */
    callSite: string
    promptVersion: string
    promptHash: string
    toolsHash: string
    tools: OpenAI.Responses.Tool[]
    /** Looked up by tool name at call time. */
    handlers: Record<string, ToolHandler>
    /** Sent ahead of the conversation on every call; never compacted. */
    preamble: InputItem[]
    /** Appended when a budget stops the run; the final call has no tools. */
    convergeMessage: string
    budget: AgentBudget
    /** Recorded on the run's first trace row: `input`, plus length and hash of `text`. */
    traceInput: { input: unknown; text: string }
}

export function toolNamesOf(spec: AgentSpec): string[] {
    return Object.keys(spec.handlers)
}
