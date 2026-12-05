// Conversation titles: a short model-written title, falling back to the first message truncated.
import OpenAI from 'openai'
import { DEFAULT_MODEL } from '../agent/loop.js'
import { hashInput, startTrace } from '../lib/trace.js'
import { createLogger } from '../utils/logger.js'

const log = createLogger('session-title')

export const TITLE_MODEL = DEFAULT_MODEL
export const TITLE_CALL_SITE = 'session_title'
export const TITLE_PROMPT_VERSION = 'title-v1'
export const TITLE_MAX_CHARS = 60
export const TITLE_TIMEOUT_MS = 10_000
/** A first message shorter than this is titled from the reply as well. */
export const SHORT_MESSAGE_CHARS = 10
/** Caps reasoning plus the title itself. */
const MAX_OUTPUT_TOKENS = 1000
/** Only the start of a long reply is sent. */
const MAX_REPLY_CHARS = 2000

const TITLE_INSTRUCTIONS = [
    'Write a title for a conversation, from its opening.',
    `At most ${TITLE_MAX_CHARS} characters, in the language of the user's message.`,
    'Name the topic, not the greeting. No quotes, no trailing punctuation.',
    'Reply with the title only.',
].join(' ')

interface TitleResponse {
    output_text: string
    usage?: {
        input_tokens: number
        output_tokens: number
        input_tokens_details?: { cached_tokens: number }
    } | null
}

/** The part of the OpenAI client this service uses; tests pass a fake. */
export interface TitleClient {
    responses: {
        create(
            body: { model: string; instructions: string; input: string; max_output_tokens: number; store: boolean },
            options?: { signal?: AbortSignal },
        ): Promise<TitleResponse>
    }
}

let defaultClient: TitleClient | undefined

function getDefaultClient(): TitleClient {
    defaultClient ??= new OpenAI({ maxRetries: 0 })
    return defaultClient
}

function collapse(text: string): string {
    return text.replace(/\s+/g, ' ').trim()
}

function truncate(text: string): string {
    const chars = [...text]
    return chars.length <= TITLE_MAX_CHARS ? text : `${chars.slice(0, TITLE_MAX_CHARS - 1).join('').trimEnd()}…`
}

/** The first message, on one line, cut to the title length. */
export function fallbackTitle(firstMessage: string): string {
    return truncate(collapse(firstMessage))
}

/** Whether the first message alone is too short to title from. */
export function needsReply(firstMessage: string): boolean {
    return [...collapse(firstMessage)].length < SHORT_MESSAGE_CHARS
}

/** Cleans the model's answer; null when nothing usable is left. */
export function cleanTitle(raw: string): string | null {
    const firstLine = raw.trim().split('\n')[0] ?? ''
    const cleaned = collapse(firstLine)
        .replace(/^["'“”‘’「」《》]+/, '')
        .replace(/["'“”‘’「」《》.。!！?？,，;；:：\s]+$/, '')
    return cleaned.length === 0 ? null : truncate(cleaned)
}

export interface GenerateTitleParams {
    userId: string
    sessionId: string
    firstMessage: string
    /** The assistant's reply, when the title waits for it. */
    reply?: string
    client?: TitleClient
    /** Write the call to llm_traces. Defaults to true. */
    trace?: boolean
}

/** Never throws: a failed or empty answer gives the fallback title. */
export async function generateTitle(params: GenerateTitleParams): Promise<string> {
    const { userId, sessionId, firstMessage, reply } = params
    const input = reply
        ? `User: ${firstMessage}\n\nAssistant: ${reply.slice(0, MAX_REPLY_CHARS)}`
        : `User: ${firstMessage}`

    const trace =
        params.trace === false
            ? null
            : startTrace({
                  callSite: TITLE_CALL_SITE,
                  callType: 'completion',
                  model: TITLE_MODEL,
                  userId,
                  recordId: sessionId,
                  promptVersion: TITLE_PROMPT_VERSION,
                  input: { sessionId, withReply: reply !== undefined },
                  inputChars: input.length,
                  inputHash: hashInput(input),
              })

    try {
        const response = await (params.client ?? getDefaultClient()).responses.create(
            {
                model: TITLE_MODEL,
                instructions: TITLE_INSTRUCTIONS,
                input,
                max_output_tokens: MAX_OUTPUT_TOKENS,
                store: false,
            },
            { signal: AbortSignal.timeout(TITLE_TIMEOUT_MS) },
        )
        await trace?.finish({
            output: response.output_text,
            ...(response.usage
                ? {
                      inputTokens: response.usage.input_tokens,
                      outputTokens: response.usage.output_tokens,
                      cachedTokens: response.usage.input_tokens_details?.cached_tokens ?? 0,
                  }
                : {}),
        })
        return cleanTitle(response.output_text) ?? fallbackTitle(firstMessage)
    } catch (err) {
        log.warn('title_failed', { sessionId, error: err instanceof Error ? err.message : String(err) })
        await trace?.fail(err)
        return fallbackTitle(firstMessage)
    }
}
