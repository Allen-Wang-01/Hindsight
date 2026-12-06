// Conversation summaries for retrieval: what was decided and why, written once a conversation goes quiet.
import { describeToolCall } from '../agent/toolDisplay.js'
import { isMemoryWrite } from '../agent/toolEffects.js'
import { pg } from '../db/client.js'
import type { Db } from '../db/types.js'
import { now } from '../lib/clock.js'
import { embedTexts, type EmbedTexts } from '../lib/embedTexts.js'
import { completeText, type TextClient } from '../lib/llmText.js'
import * as evidenceRepo from '../repositories/evidenceRepository.js'
import * as messageRepo from '../repositories/messageRepository.js'
import type { MessageWithToolCalls } from '../repositories/messageRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'

export const SESSION_SUMMARY_CALL_SITE = 'session_summary'
export const SESSION_EMBEDDING_CALL_SITE = 'embedding_session_summary'
export const SESSION_SUMMARY_PROMPT_VERSION = 'session-summary-v1'
/** Only the end of a very long conversation is sent. */
export const TRANSCRIPT_MAX_CHARS = 40_000
/** The model's answer when nothing is worth keeping. */
const NOTHING = 'NONE'

const INSTRUCTIONS = [
    "Summarize a conversation between a user and their goal assistant, for the user's long-term memory.",
    'Keep what matters later: decisions about goals and the reasons for them, plans and changes of plan,',
    'progress and problems mentioned, life circumstances that affect the goals, and preferences the user stated.',
    'Leave out small talk, general questions and anything not about the user.',
    'Write 2 to 6 plain sentences in the language of the conversation, with concrete numbers and dates.',
    `If nothing is worth remembering, reply ${NOTHING}.`,
].join(' ')

export interface SessionSummaryDeps {
    db?: Db
    client?: TextClient
    embed?: EmbedTexts
    trace?: boolean
}

export type SessionSummaryResult = 'skipped' | 'empty' | 'summarized'

function stamp(d: Date): string {
    return d.toISOString().slice(0, 16).replace('T', ' ')
}

/** The conversation as plain text: messages, and the actions taken as one line each. */
export function transcriptOf(messages: MessageWithToolCalls[]): string {
    const lines: string[] = []
    for (const m of messages) {
        if (m.role === 'user') {
            lines.push(`[${stamp(m.occurredAt)}] User: ${m.content}`)
            continue
        }
        for (const call of m.toolCalls) {
            const display = describeToolCall(call)
            const done = call.ok ? (isMemoryWrite(call.name, call.ok, call.result) ? 'done' : 'noted') : 'failed'
            lines.push(`  (action ${done}: ${display.label}${display.target ? ` · ${display.target}` : ''})`)
        }
        if (m.content.trim()) lines.push(`Assistant: ${m.content}`)
    }
    const text = lines.join('\n')
    return text.length <= TRANSCRIPT_MAX_CHARS ? text : text.slice(text.length - TRANSCRIPT_MAX_CHARS)
}

/**
 * Writes the session's summary and its embedding. Skips a session with nothing new since the last
 * summary; an empty summary removes the embedding.
 */
export async function summarizeSession(
    userId: string,
    sessionId: string,
    deps: SessionSummaryDeps = {},
): Promise<SessionSummaryResult> {
    const db = deps.db ?? pg
    const session = await sessionRepo.findById(userId, sessionId, db)
    if (!session?.lastMessageAt) return 'skipped'
    if (session.summarizedAt && session.summarizedAt >= session.lastMessageAt) return 'skipped'

    const messages = await messageRepo.listBySession(session.id, db)
    const raw = await completeText({
        callSite: SESSION_SUMMARY_CALL_SITE,
        promptVersion: SESSION_SUMMARY_PROMPT_VERSION,
        instructions: INSTRUCTIONS,
        input: transcriptOf(messages),
        userId,
        recordId: session.id,
        maxOutputTokens: 2000,
        timeoutMs: 60_000,
        ...(deps.client ? { client: deps.client } : {}),
        ...(deps.trace === false ? { trace: false } : {}),
    })
    const summary = raw === NOTHING || raw.startsWith(`${NOTHING}.`) ? '' : raw

    await sessionRepo.setSummary(session.id, summary, now(), db)
    if (!summary) {
        await evidenceRepo.deleteBySource('session_summary', session.id, db)
        return 'empty'
    }

    // A conversation about exactly one goal is filed under it; otherwise under none.
    const goalIds = new Set(messages.flatMap((m) => m.toolCalls.map((c) => c.goalId)).filter((id) => id !== null))
    const [embedding] = await (deps.embed ?? embedTexts)([summary], {
        callSite: SESSION_EMBEDDING_CALL_SITE,
        userId,
        recordId: session.id,
    })
    await evidenceRepo.upsert(
        {
            userId,
            kind: 'session_summary',
            sourceId: session.id,
            sessionId: session.id,
            goalId: goalIds.size === 1 ? [...goalIds][0]! : null,
            content: summary,
            embedding: embedding!,
            occurredAt: session.lastMessageAt,
        },
        db,
    )
    return 'summarized'
}
