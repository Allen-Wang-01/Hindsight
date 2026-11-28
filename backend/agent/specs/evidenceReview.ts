import { DEFAULT_BUDGET } from '../loop.js'
import {
    AGENT_PROMPT_HASH,
    AGENT_PROMPT_VERSION,
    AGENT_SYSTEM_PROMPT,
    CONVERGE_MESSAGE,
    buildEvidenceMessage,
} from '../prompts/evidenceReview.js'
import type { AgentSpec } from '../spec.js'
import { AGENT_TOOLS, AGENT_TOOLS_HASH } from '../tools/definitions.js'
import { TOOL_HANDLERS } from '../tools/stubs.js'
import type { FixtureInput } from '../tools/stubs.js'

export const EVIDENCE_REVIEW_CALL_SITE = 'agent_turn'

/** The evidence review demo: one fixture evidence entry, fixture-backed stub tools. */
export function buildEvidenceReviewSpec(input: FixtureInput): AgentSpec {
    const evidenceMessage = buildEvidenceMessage(input)
    return {
        name: 'evidence_review',
        callSite: EVIDENCE_REVIEW_CALL_SITE,
        promptVersion: AGENT_PROMPT_VERSION,
        promptHash: AGENT_PROMPT_HASH,
        toolsHash: AGENT_TOOLS_HASH,
        tools: AGENT_TOOLS,
        handlers: TOOL_HANDLERS,
        preamble: [
            { role: 'developer', content: AGENT_SYSTEM_PROMPT },
            { role: 'user', content: evidenceMessage },
        ],
        convergeMessage: CONVERGE_MESSAGE,
        budget: DEFAULT_BUDGET,
        traceInput: {
            input: { inputId: input.id, evidence: input.evidence },
            text: `${AGENT_SYSTEM_PROMPT}\n\n${evidenceMessage}`,
        },
    }
}
