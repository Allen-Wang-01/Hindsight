// Conversation summaries for retrieval: what was decided and why, written once a conversation goes quiet.
// The same call infers which goals the conversation was about and what progress was made on them.
import { z } from 'zod'
import { describeToolCall } from '../agent/toolDisplay.js'
import { isMemoryWrite } from '../agent/toolEffects.js'
import { pg } from '../db/client.js'
import type { Db } from '../db/types.js'
import { now } from '../lib/clock.js'
import { embedTexts, type EmbedTexts } from '../lib/embedTexts.js'
import { completeText, type TextClient } from '../lib/llmText.js'
import * as evidenceRepo from '../repositories/evidenceRepository.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as progressRepo from '../repositories/progressEventRepository.js'
import * as messageRepo from '../repositories/messageRepository.js'
import type { MessageWithToolCalls } from '../repositories/messageRepository.js'
import * as sessionRepo from '../repositories/sessionRepository.js'
import { saveExtraction, type ExtractionInput } from './progressExtraction.js'

export const SESSION_SUMMARY_CALL_SITE = 'session_summary'
export const SESSION_EMBEDDING_CALL_SITE = 'embedding_session_summary'
export const SESSION_SUMMARY_PROMPT_VERSION = 'session-summary-v2'
/** Only the end of a very long conversation is sent. */
export const TRANSCRIPT_MAX_CHARS = 40_000
/** The model's answer when nothing is worth keeping. */
const NOTHING = 'NONE'

const INSTRUCTIONS = [
    'You read a conversation between a user and their goal assistant, with the list of the user\'s active goals,',
    'and reply with only a JSON object: {"summary": "...", "goal_ids": ["..."], "progress": [...]}.',
    '',
    "summary: a summary for the user's long-term memory.",
    'Keep what matters later: decisions about goals and the reasons for them, plans and changes of plan,',
    'progress and problems mentioned, life circumstances that affect the goals, and preferences the user stated.',
    'Leave out small talk, general questions and anything not about the user.',
    'Write 2 to 6 plain sentences in the language of the conversation, with concrete numbers and dates.',
    'If nothing is worth remembering, use an empty string.',
    '',
    'goal_ids: ids of the active goals this conversation was about (worked on, practised or discussed). Only ids from the list.',
    '',
    'progress: one entry per active goal the user actually worked on in this conversation (practised, studied,',
    'built, wrote), except goals listed as already having progress recorded. Each entry:',
    '{"goal_id": "...", "summary": one sentence on what was done, concrete (topics, counts, scores),',
    '"weak_points": short items the user got wrong or struggled with (empty list if none),',
    '"card_title": an offer to record it, starting with a verb, at most 60 characters,',
    '"card_body": one or two sentences on what was done and the weak points,',
    '"chat_opener": what the user would say to go over it, one sentence in the user\'s voice}.',
    'Plans, intentions and things only talked about are not progress. When unsure, leave progress empty.',
    'Write summary, progress and card text in the language of the conversation.',
].join('\n')

const outputSchema = z.object({
    summary: z.string(),
    goal_ids: z.array(z.string()).default([]),
    progress: z
        .array(
            z.object({
                goal_id: z.string(),
                summary: z.string().trim().min(1).max(500),
                weak_points: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
                card_title: z.string().max(120).optional(),
                card_body: z.string().max(600).optional(),
                chat_opener: z.string().max(300).optional(),
            }),
        )
        .default([]),
})

/** The model's reply: a JSON object, or plain text kept as the summary. Broken JSON throws, so the item is retried. */
export function parseSummaryOutput(raw: string): { summary: string; extraction: ExtractionInput } {
    const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    if (!text.startsWith('{')) {
        const summary = text === NOTHING || text.startsWith(`${NOTHING}.`) ? '' : text
        return { summary, extraction: { goalIds: [], progress: [] } }
    }
    const parsed = outputSchema.safeParse(JSON.parse(text))
    if (!parsed.success) throw new Error(`session summary output did not match: ${parsed.error.message}`)
    const { summary, goal_ids, progress } = parsed.data
    return {
        summary: summary.trim(),
        extraction: {
            goalIds: goal_ids,
            progress: progress.map((p) => ({
                goalId: p.goal_id,
                summary: p.summary,
                weakPoints: p.weak_points,
                cardTitle: p.card_title,
                cardBody: p.card_body,
                chatOpener: p.chat_opener,
            })),
        },
    }
}

export interface SessionSummaryDeps {
    db?: Db
    client?: TextClient
    embed?: EmbedTexts
    trace?: boolean
}

export type SessionSummaryStatus = 'skipped' | 'empty' | 'summarized'

export interface SessionSummaryResult {
    status: SessionSummaryStatus
    /** Goals linked to the conversation as inferred. */
    linkedGoals: number
    /** Progress cards added or refreshed. */
    cards: number
}

const SKIPPED: SessionSummaryResult = { status: 'skipped', linkedGoals: 0, cards: 0 }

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
 * Writes the session's summary and its embedding, links the goals it was about and raises progress
 * cards. Skips a session with nothing new since the last summary; an empty summary removes the embedding.
 */
export async function summarizeSession(
    userId: string,
    sessionId: string,
    deps: SessionSummaryDeps = {},
): Promise<SessionSummaryResult> {
    const db = deps.db ?? pg
    const session = await sessionRepo.findById(userId, sessionId, db)
    if (!session?.lastMessageAt) return SKIPPED
    if (session.summarizedAt && session.summarizedAt >= session.lastMessageAt) return SKIPPED

    const [messages, activeGoals, recordedGoalIds] = await Promise.all([
        messageRepo.listBySession(session.id, db),
        goalRepo.listByUser(userId, { lifecycle: 'active' }, db),
        progressRepo.listGoalIdsBySessionByUser(userId, session.id, db),
    ])
    const raw = await completeText({
        callSite: SESSION_SUMMARY_CALL_SITE,
        promptVersion: SESSION_SUMMARY_PROMPT_VERSION,
        instructions: INSTRUCTIONS,
        input: summaryInput(transcriptOf(messages), activeGoals, recordedGoalIds),
        userId,
        recordId: session.id,
        maxOutputTokens: 3000,
        timeoutMs: 60_000,
        ...(deps.client ? { client: deps.client } : {}),
        ...(deps.trace === false ? { trace: false } : {}),
    })
    const { summary, extraction } = parseSummaryOutput(raw)

    const { linkedGoals, cards } = await saveExtraction(userId, session, extraction, { activeGoals, recordedGoalIds }, db)
    await sessionRepo.setSummary(session.id, summary, now(), db)
    if (!summary) {
        await evidenceRepo.deleteBySource('session_summary', session.id, db)
        return { status: 'empty', linkedGoals, cards }
    }

    // A conversation about exactly one goal (from its tool calls or inferred) is filed under it; otherwise under none.
    const activeIds = new Set(activeGoals.map((g) => g.id))
    const inferred = [...extraction.goalIds, ...extraction.progress.map((p) => p.goalId)].filter((id) => activeIds.has(id))
    const goalIds = new Set([
        ...messages.flatMap((m) => m.toolCalls.map((c) => c.goalId)).filter((id) => id !== null),
        ...inferred,
    ])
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
    return { status: 'summarized', linkedGoals, cards }
}

function summaryInput(transcript: string, goals: { id: string; title: string; type: string }[], recorded: string[]): string {
    const goalLines = goals.length > 0 ? goals.map((g) => `- ${g.id} "${g.title}" (${g.type})`).join('\n') : '(none)'
    const recordedLine = recorded.length > 0 ? recorded.join(', ') : '(none)'
    return [
        'Active goals:',
        goalLines,
        '',
        `Already have progress recorded in this conversation: ${recordedLine}`,
        '',
        'Conversation:',
        transcript,
    ].join('\n')
}
