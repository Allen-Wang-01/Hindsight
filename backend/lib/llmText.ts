// One-shot text completion with an llm_traces row, for background jobs such as summaries.
import OpenAI from 'openai'
import { DEFAULT_MODEL } from '../agent/loop.js'
import { hashInput, startTrace } from './trace.js'

interface TextResponse {
    output_text: string
    usage?: {
        input_tokens: number
        output_tokens: number
        input_tokens_details?: { cached_tokens: number }
    } | null
}

/** The part of the OpenAI client used here; tests pass a fake. */
export interface TextClient {
    responses: {
        create(
            body: { model: string; instructions: string; input: string; max_output_tokens: number; store: boolean },
            options?: { signal?: AbortSignal },
        ): Promise<TextResponse>
    }
}

let defaultClient: TextClient | undefined

function getDefaultClient(): TextClient {
    defaultClient ??= new OpenAI({ maxRetries: 2 })
    return defaultClient
}

export interface CompleteTextParams {
    callSite: string
    promptVersion: string
    instructions: string
    input: string
    userId: string
    /** The row the call is about, e.g. a goal or session id. */
    recordId: string
    maxOutputTokens: number
    timeoutMs: number
    model?: string
    client?: TextClient
    /** Write the call to llm_traces. Defaults to true. */
    trace?: boolean
}

/** Returns the model's text, trimmed. Throws when the call fails. */
export async function completeText(params: CompleteTextParams): Promise<string> {
    const model = params.model ?? DEFAULT_MODEL
    const trace =
        params.trace === false
            ? null
            : startTrace({
                  callSite: params.callSite,
                  callType: 'completion',
                  model,
                  userId: params.userId,
                  recordId: params.recordId,
                  promptVersion: params.promptVersion,
                  inputChars: params.input.length,
                  inputHash: hashInput(params.input),
              })
    try {
        const response = await (params.client ?? getDefaultClient()).responses.create(
            {
                model,
                instructions: params.instructions,
                input: params.input,
                max_output_tokens: params.maxOutputTokens,
                store: false,
            },
            { signal: AbortSignal.timeout(params.timeoutMs) },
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
        return response.output_text.trim()
    } catch (err) {
        await trace?.fail(err)
        throw err
    }
}
