// Goal notes: free Markdown the agent keeps per goal, edited by exact text replacement with a version check.
import { pg } from '../db/client.js'
import type { GoalNotes } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import * as goalRepo from '../repositories/goalRepository.js'
import * as notesRepo from '../repositories/goalNotesRepository.js'
import { DomainValidationError, NotFoundError } from './errors.js'
import { mutateGoal, sourceColumns, type MutationOptions } from './goalMutation.js'

export const NOTES_MAX_CHARS = 6000

export interface NotesView {
    content: string
    /** 0 when the goal has no notes yet. */
    version: number
    updatedAt: Date | null
    sourceSessionId: string | null
}

export interface NotesEdit {
    oldText: string
    newText: string
}

export interface SavedNotes {
    content: string
    version: number
    /** False when the content was already the same; nothing was saved. */
    changed: boolean
}

export function notesView(row: GoalNotes | undefined): NotesView {
    return row
        ? { content: row.content, version: row.version, updatedAt: row.updatedAt, sourceSessionId: row.sourceSessionId }
        : { content: '', version: 0, updatedAt: null, sourceSessionId: null }
}

export function charCount(text: string): number {
    return Array.from(text).length
}

/** Non-overlapping occurrences of needle in text. */
function countOccurrences(text: string, needle: string): number {
    let count = 0
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++
    return count
}

function checkLength(content: string): void {
    const length = charCount(content)
    if (length > NOTES_MAX_CHARS) {
        throw new DomainValidationError(
            'notes_too_long',
            `The notes would be ${length} characters; the limit is ${NOTES_MAX_CHARS}. ` +
                'Make them shorter first: merge entries, drop what is long settled.',
        )
    }
}

function checkBase(baseVersion: number, current: number): void {
    if (baseVersion !== current) {
        throw new DomainValidationError(
            'stale_version',
            `The notes are at version ${current}, not ${baseVersion}: they changed since you read them. ` +
                'Read them again (read_notes) and redo the edit.',
        )
    }
}

/** Applies edits in order; each old text must occur exactly once in the text as it stands then. */
export function applyEdits(content: string, edits: NotesEdit[]): string {
    if (edits.length === 0) throw new DomainValidationError('empty_edit', 'Pass at least one edit.')
    let text = content
    edits.forEach((edit, i) => {
        const which = edits.length > 1 ? `Edit ${i + 1}: ` : ''
        if (edit.oldText === '') {
            throw new DomainValidationError('empty_edit', `${which}old_text is empty. To add text, include the line it goes after in old_text.`)
        }
        if (edit.oldText === edit.newText) {
            throw new DomainValidationError('empty_edit', `${which}old_text and new_text are the same.`)
        }
        const count = countOccurrences(text, edit.oldText)
        if (count === 0) {
            throw new DomainValidationError(
                'no_match',
                `${which}old_text was not found in the notes. Copy it exactly from the current notes (read_notes), ` +
                    'without line numbers.',
            )
        }
        if (count > 1) {
            throw new DomainValidationError(
                'multiple_matches',
                `${which}old_text occurs ${count} times. Include more of the surrounding text so it occurs once.`,
            )
        }
        const at = text.indexOf(edit.oldText)
        text = text.slice(0, at) + edit.newText + text.slice(at + edit.oldText.length)
    })
    return text
}

/** Validates initial notes for a new goal; returns the content to save, or null for none. */
export function normalizeInitialNotes(content: string | null | undefined): string | null {
    const text = content?.trim() ?? ''
    if (text === '') return null
    checkLength(text)
    return text
}

export async function getNotes(userId: string, goalId: string, db: Db = pg): Promise<NotesView> {
    const [goal, row] = await Promise.all([goalRepo.findById(userId, goalId, db), notesRepo.findByGoal(goalId, db)])
    if (!goal) throw new NotFoundError('goal', goalId)
    return notesView(row)
}

export async function editNotes(
    userId: string,
    goalId: string,
    baseVersion: number,
    edits: NotesEdit[],
    opts: MutationOptions = {},
): Promise<SavedNotes> {
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, at }) => {
        const current = notesView(await notesRepo.findByGoal(goalId, tx))
        checkBase(baseVersion, current.version)
        const content = applyEdits(current.content, edits)
        checkLength(content)
        const version = current.version + 1
        await notesRepo.save({ goalId, content, version, at, ...sourceColumns(opts.source) }, tx)
        return { result: { content, version, changed: true }, changes: [], touched: true }
    })
    return result
}

/** Replaces the whole notes. base_version is required once the notes have content. */
export async function writeNotes(
    userId: string,
    goalId: string,
    content: string,
    baseVersion: number | null,
    opts: MutationOptions = {},
): Promise<SavedNotes> {
    const text = content.trim()
    checkLength(text)
    const { result } = await mutateGoal(userId, goalId, opts, async ({ tx, at }) => {
        const current = notesView(await notesRepo.findByGoal(goalId, tx))
        if (baseVersion === null && current.content !== '') {
            throw new DomainValidationError(
                'stale_version',
                `The notes already have content (version ${current.version}). Pass base_version to replace them, ` +
                    'or change them with edit_notes.',
            )
        }
        if (baseVersion !== null) checkBase(baseVersion, current.version)
        if (text === current.content) {
            return { result: { content: text, version: current.version, changed: false }, changes: [] }
        }
        const version = current.version + 1
        await notesRepo.save({ goalId, content: text, version, at, ...sourceColumns(opts.source) }, tx)
        return { result: { content: text, version, changed: true }, changes: [], touched: true }
    })
    return result
}
