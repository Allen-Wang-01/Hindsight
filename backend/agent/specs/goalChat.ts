import type { AgentBudget } from '../loop.js'
import {
    GOAL_CHAT_CONVERGE_MESSAGE,
    GOAL_CHAT_PROMPT_HASH,
    GOAL_CHAT_PROMPT_VERSION,
    GOAL_CHAT_SYSTEM_PROMPT,
} from '../prompts/goalChat.js'
import type { AgentSpec, InputItem } from '../spec.js'
import { GOAL_HANDLERS } from '../tools/goalHandlers.js'
import { GOAL_TOOLS, GOAL_TOOLS_HASH } from '../tools/goalTools.js'
import type { ToolHandler } from '../tools/types.js'

export const GOAL_CHAT_CALL_SITE = 'goal_chat_turn'

export const GOAL_CHAT_BUDGET: AgentBudget = {
    maxTurns: 8,
    maxToolCalls: 12,
    maxInputTokens: 300_000,
    maxCostUsd: 0.2,
}

/** Wall-clock limit on one goal chat run started over HTTP. */
export const GOAL_CHAT_DEADLINE_MS = 180_000

/** Valid fault injection targets for goal chat runs. */
export const GOAL_CHAT_TOOL_NAMES: string[] = Object.keys(GOAL_HANDLERS)

export interface GoalChatContext {
    /** Skill catalog, core skill and loaded skills (see context/skills.ts). */
    skillsText: string
    /** What is remembered about the user (see context/userMemory.ts). */
    userMemoryText: string
    /** Rendered conversation so far (see context/history.ts). */
    history: InputItem[]
    activeGoalsText: string
    /** Pending proposals and this conversation's resolved ones (see context/proposals.ts). */
    proposalsText: string
    /** The feed card the conversation was opened from; empty when none (see context/feedOrigin.ts). */
    feedOriginText?: string
    workingSetText: string
    userMessage: string
    sessionId: string
    /** Defaults to GOAL_HANDLERS; tests pass handlers bound to their database. */
    handlers?: Record<string, ToolHandler>
}

function textOf(item: InputItem): string {
    return 'content' in item && typeof item.content === 'string' ? item.content : JSON.stringify(item)
}

/**
 * Preamble order keeps the stable part first for prompt caching:
 * prompt, skills, user memory, history, active goals, proposals, feed card, working set, message.
 */
export function buildGoalChatSpec(ctx: GoalChatContext): AgentSpec {
    const preamble: InputItem[] = [
        { role: 'developer', content: GOAL_CHAT_SYSTEM_PROMPT },
        { role: 'developer', content: ctx.skillsText },
        { role: 'developer', content: ctx.userMemoryText },
        ...ctx.history,
        { role: 'developer', content: ctx.activeGoalsText },
        { role: 'developer', content: ctx.proposalsText },
        ...(ctx.feedOriginText ? [{ role: 'developer' as const, content: ctx.feedOriginText }] : []),
        { role: 'developer', content: ctx.workingSetText },
        { role: 'user', content: ctx.userMessage },
    ]
    return {
        name: 'goal_chat',
        callSite: GOAL_CHAT_CALL_SITE,
        promptVersion: GOAL_CHAT_PROMPT_VERSION,
        promptHash: GOAL_CHAT_PROMPT_HASH,
        toolsHash: GOAL_TOOLS_HASH,
        tools: GOAL_TOOLS,
        handlers: ctx.handlers ?? GOAL_HANDLERS,
        preamble,
        convergeMessage: GOAL_CHAT_CONVERGE_MESSAGE,
        budget: GOAL_CHAT_BUDGET,
        traceInput: {
            input: { sessionId: ctx.sessionId, message: ctx.userMessage },
            text: preamble.map(textOf).join('\n\n'),
        },
    }
}
