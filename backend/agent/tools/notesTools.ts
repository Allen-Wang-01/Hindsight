// Goal notes tools for the goal chat agent: read_notes, edit_notes, write_notes.
import type OpenAI from 'openai'
import { z } from 'zod'
import type { Db } from '../../db/types.js'
import * as notes from '../../services/goalNotesService.js'
import type { ToolHandler, ToolOutcome } from './types.js'
import { validatedTool } from './validatedTool.js'

type JsonSchema = Record<string, unknown>

const goalId: JsonSchema = {
    type: 'string',
    description: 'Goal id from the active goal list or a dossier. Never invent one.',
}
const baseVersion: JsonSchema = {
    type: 'integer',
    description: 'The notes version you are changing, from the dossier or read_notes (0 when there are no notes yet).',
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

export const NOTES_TOOLS: OpenAI.Responses.Tool[] = [
    tool(
        'read_notes',
        "Read a goal's notes with line numbers and their version. The dossier already shows the notes; use this " +
            'when an edit failed or the dossier you have may be out of date.',
        { goal_id: goalId },
        ['goal_id'],
    ),
    tool(
        'edit_notes',
        "Change a goal's notes by replacing exact text. Each old_text must be copied exactly from the current notes " +
            '(without line numbers) and occur exactly once; include a few more words or the whole line to make it ' +
            'unique. Edits apply in order, and if any one fails nothing is saved. Keep edits small: change the ' +
            'lines that need it, never retype the whole notes.',
        {
            goal_id: goalId,
            base_version: baseVersion,
            edits: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        old_text: { type: 'string', description: 'Exact text to replace, occurring once.' },
                        new_text: { type: 'string', description: 'Replacement text; empty to delete old_text.' },
                    },
                    required: ['old_text', 'new_text'],
                },
            },
        },
        ['goal_id', 'base_version', 'edits'],
    ),
    tool(
        'write_notes',
        `Write a goal's notes in full (Markdown, at most ${notes.NOTES_MAX_CHARS} characters). Use it to start the ` +
            'notes, or to restructure them when the user asks; otherwise change them with edit_notes. Once the notes ' +
            'have content, base_version is required.',
        {
            goal_id: goalId,
            content: { type: 'string', description: 'The complete notes.' },
            base_version: baseVersion,
        },
        ['goal_id', 'content'],
    ),
]

/** Notes text with 1-based line numbers, for orientation only. */
export function numberLines(content: string): string {
    return content
        .split('\n')
        .map((line, i) => `${i + 1}\t${line}`)
        .join('\n')
}

function saved(goalId: string, result: notes.SavedNotes): ToolOutcome {
    if (!result.changed) {
        return { result: { goal_id: goalId, note: 'Nothing changed: the notes already say this.' }, goal: { goalId } }
    }
    return {
        result: { goal_id: goalId, version: result.version, chars: notes.charCount(result.content) },
        goal: { goalId },
    }
}

const id = z.string().min(1)
const version = z.number().int().min(0)

export function createNotesHandlers(db: Db): Record<string, ToolHandler> {
    return {
        read_notes: validatedTool('read_notes', z.object({ goal_id: id }), db, async (a, { userId }) => {
            const view = await notes.getNotes(userId, a.goal_id, db)
            return {
                result: {
                    goal_id: a.goal_id,
                    version: view.version,
                    chars: notes.charCount(view.content),
                    max_chars: notes.NOTES_MAX_CHARS,
                    notes: view.version === 0 ? '(no notes yet)' : numberLines(view.content),
                },
                goal: { goalId: a.goal_id },
            }
        }),

        edit_notes: validatedTool(
            'edit_notes',
            z.object({
                goal_id: id,
                base_version: version,
                edits: z.array(z.object({ old_text: z.string(), new_text: z.string() })).min(1),
            }),
            db,
            async (a, { userId, opts }) => {
                const edits = a.edits.map((e) => ({ oldText: e.old_text, newText: e.new_text }))
                return saved(a.goal_id, await notes.editNotes(userId, a.goal_id, a.base_version, edits, opts))
            },
        ),

        write_notes: validatedTool(
            'write_notes',
            z.object({ goal_id: id, content: z.string(), base_version: version.nullable().optional() }),
            db,
            async (a, { userId, opts }) =>
                saved(a.goal_id, await notes.writeNotes(userId, a.goal_id, a.content, a.base_version ?? null, opts)),
        ),
    }
}
