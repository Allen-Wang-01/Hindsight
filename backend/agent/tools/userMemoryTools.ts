// User memory tools for the goal chat agent: remember, update_memory, forget.
import type OpenAI from 'openai'
import { z } from 'zod'
import type { UserMemory, UserMemoryValue } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import * as userMemory from '../../services/userMemoryService.js'
import { toolError } from './types.js'
import type { ToolHandler, ToolOutcome } from './types.js'
import { validatedTool } from './validatedTool.js'

type JsonSchema = Record<string, unknown>

const memoryId: JsonSchema = {
    type: 'string',
    description: 'Memory id from the "About the user" list. Never invent one.',
}
const kind: JsonSchema = {
    type: 'string',
    enum: ['fact', 'preference', 'context'],
    description:
        'fact: something true about the user (job, family, where they live). ' +
        'preference: how they like to work or how they want you to behave. ' +
        'context: a situation that holds for a while (a busy month, a trip); give valid_until when the end is known.',
}
const content: JsonSchema = {
    type: 'string',
    description:
        `One short statement in your own words, at most ${userMemory.MAX_CONTENT_LENGTH} characters, in the user's ` +
        'language. It must make sense on its own, has no "I" or "the user" as subject, keeps numbers, dates and ' +
        'names, and adds nothing the user did not say. Example: "Studies best in the morning".',
}
const validUntil: JsonSchema = {
    type: ['string', 'null'],
    description: 'Last day this holds, as YYYY-MM-DD (today or later). After it, the memory is no longer loaded.',
}

function tool(name: string, description: string, properties: JsonSchema, required: string[]): OpenAI.Responses.Tool {
    return {
        type: 'function',
        name,
        strict: false,
        description,
        parameters: { type: 'object', properties, required },
    }
}

export const USER_MEMORY_TOOLS: OpenAI.Responses.Tool[] = [
    tool(
        'remember',
        'Save something about the user that stays true across goals and over time. Only for what will still ' +
            'matter in another goal or a month from now; never for small talk, one-off questions, or anything ' +
            'that belongs in a goal. If a related memory already exists, use update_memory instead.',
        { kind, content, valid_until: { ...validUntil, type: 'string' } },
        ['kind', 'content'],
    ),
    tool(
        'update_memory',
        'Change a memory when what the user says replaces or refines it, instead of saving a second, ' +
            'contradicting one. Pass only the fields that change.',
        {
            memory_id: memoryId,
            content,
            kind,
            valid_until: { ...validUntil, description: `${String(validUntil.description)} Pass null to clear it.` },
        },
        ['memory_id'],
    ),
    tool(
        'forget',
        'Stop remembering something that is no longer true or that the user asks you to forget. ' +
            'The user can still restore it on the Memory page.',
        { memory_id: memoryId },
        ['memory_id'],
    ),
]

function memoryView(m: UserMemory) {
    return { memory_id: m.id, kind: m.kind, content: m.content, valid_until: m.validUntil }
}

function valueView(v: UserMemoryValue) {
    return { kind: v.kind, content: v.content, valid_until: v.validUntil }
}

function written(m: UserMemory, result: Record<string, unknown>): ToolOutcome {
    return { result, userMemory: { memoryId: m.id } }
}

const id = z.string().min(1)

export function createUserMemoryHandlers(db: Db): Record<string, ToolHandler> {
    return {
        remember: validatedTool(
            'remember',
            z.object({ kind: z.string(), content: z.string(), valid_until: z.string().nullable().optional() }),
            db,
            async (a, { userId, opts }) => {
                const memory = await userMemory.remember(
                    userId,
                    { kind: a.kind as UserMemory['kind'], content: a.content, validUntil: a.valid_until ?? null },
                    opts,
                )
                return written(memory, { memory: memoryView(memory) })
            },
        ),

        update_memory: validatedTool(
            'update_memory',
            z.object({
                memory_id: id,
                content: z.string().optional(),
                kind: z.string().optional(),
                valid_until: z.string().nullable().optional(),
            }),
            db,
            async (a, { userId, opts }) => {
                if (a.content === undefined && a.kind === undefined && a.valid_until === undefined) {
                    return { result: toolError('invalid_argument', 'pass at least one field to change') }
                }
                const { memory, before, changed } = await userMemory.update(
                    userId,
                    a.memory_id,
                    {
                        ...(a.content !== undefined ? { content: a.content } : {}),
                        ...(a.kind !== undefined ? { kind: a.kind as UserMemory['kind'] } : {}),
                        ...(a.valid_until !== undefined ? { validUntil: a.valid_until } : {}),
                    },
                    opts,
                )
                if (!changed) {
                    return { result: { memory_id: memory.id, note: 'Nothing changed: the memory already says this.' } }
                }
                return written(memory, { memory: memoryView(memory), before: valueView(before) })
            },
        ),

        forget: validatedTool('forget', z.object({ memory_id: id }), db, async (a, { userId, opts }) => {
            const memory = await userMemory.archive(userId, a.memory_id, opts)
            return written(memory, { forgotten: memoryView(memory) })
        }),
    }
}
