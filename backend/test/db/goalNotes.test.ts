import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { goalNoteVersions, memoryChanges, type User } from '../../db/schema/index.js'
import { resetClock, setClockForTests } from '../../lib/clock.js'
import { createTestDb, insertTestUser, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const notes = await import('../../services/goalNotesService.js')
const goals = await import('../../services/goalService.js')
const dossiers = await import('../../services/dossierService.js')
const sessionRepo = await import('../../repositories/sessionRepository.js')
const { renderDossier } = await import('../../agent/dossierRender.js')
const { createGoalHandlers } = await import('../../agent/tools/goalHandlers.js')
const { describeToolCall } = await import('../../agent/toolDisplay.js')
const { isMemoryWrite } = await import('../../agent/toolEffects.js')
const { DomainValidationError, NotFoundError } = await import('../../services/errors.js')

const NOW = new Date('2026-12-08T10:00:00Z')

let t: TestDb
let user: User

beforeAll(async () => {
    t = await createTestDb()
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.truncateAll()
    user = await insertTestUser(t.db)
    let ticks = 0
    setClockForTests(() => new Date(NOW.getTime() + ticks++ * 1000))
})

afterEach(() => {
    resetClock()
})

const opts = () => ({ db: t.db, source: { sessionId: 's1', runId: 'r1' } })

async function newGoal(extra: { notes?: string } = {}) {
    return goals.createGoal(user.id, { type: 'learning', title: 'JLPT N3', ...extra }, { db: t.db })
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
    try {
        await promise
    } catch (err) {
        if (err instanceof DomainValidationError) return err.code
        throw err
    }
    throw new Error('expected a DomainValidationError')
}

const START = '## Covered\n- Lesson 1\n## Weak points\n- て-form · missed 1×'

describe('applyEdits', () => {
    it('applies edits in order, each against the text left by the one before', () => {
        const out = notes.applyEdits('a b c', [
            { oldText: 'b', newText: 'B B' },
            { oldText: 'B B c', newText: 'done' },
        ])
        expect(out).toBe('a done')
    })

    it('treats replacement text literally', () => {
        expect(notes.applyEdits('price', [{ oldText: 'price', newText: '$& $1' }])).toBe('$& $1')
    })

    it('reports which edit failed and why', () => {
        const fail = (edits: { oldText: string; newText: string }[]) => {
            try {
                notes.applyEdits('x y x', edits)
            } catch (err) {
                return err as InstanceType<typeof DomainValidationError>
            }
            throw new Error('expected a failure')
        }
        expect(fail([{ oldText: 'y', newText: 'z' }, { oldText: 'q', newText: 'r' }])).toMatchObject({
            code: 'no_match',
            message: expect.stringMatching(/^Edit 2: /),
        })
        expect(fail([{ oldText: 'x', newText: 'z' }])).toMatchObject({
            code: 'multiple_matches',
            message: expect.stringContaining('occurs 2 times'),
        })
        expect(fail([{ oldText: '', newText: 'z' }]).code).toBe('empty_edit')
        expect(fail([{ oldText: 'y', newText: 'y' }]).code).toBe('empty_edit')
        expect(fail([]).code).toBe('empty_edit')
    })
})

describe('goal notes service', () => {
    it('starts empty at version 0 and hides other users\' goals', async () => {
        const goal = await newGoal()
        expect(await notes.getNotes(user.id, goal.id, t.db)).toEqual({
            content: '',
            version: 0,
            updatedAt: null,
            sourceSessionId: null,
        })
        const other = await insertTestUser(t.db)
        await expect(notes.getNotes(other.id, goal.id, t.db)).rejects.toBeInstanceOf(NotFoundError)
    })

    it('writes, keeps every version, bumps the goal version, and logs no memory change', async () => {
        const goal = await newGoal()
        const changesBefore = (await t.db.select().from(memoryChanges)).length

        const first = await notes.writeNotes(user.id, goal.id, `  ${START}\n`, null, opts())
        expect(first).toEqual({ content: START, version: 1, changed: true })
        const second = await notes.editNotes(user.id, goal.id, 1, [{ oldText: 'Lesson 1', newText: 'Lessons 1–2' }], opts())
        expect(second.version).toBe(2)

        const view = await notes.getNotes(user.id, goal.id, t.db)
        expect(view).toMatchObject({ version: 2, sourceSessionId: 's1' })
        expect(view.content).toContain('- Lessons 1–2')
        const versions = await t.db.select().from(goalNoteVersions)
        expect(versions.map((v) => v.version).sort()).toEqual([1, 2])
        expect((await goals.getGoal(user.id, goal.id, t.db)).version).toBe(3)
        expect(await t.db.select().from(memoryChanges)).toHaveLength(changesBefore)
    })

    it('rejects a stale or missing base version, and saves nothing on a failed edit', async () => {
        const goal = await newGoal()
        await notes.writeNotes(user.id, goal.id, START, null, opts())

        expect(await codeOf(notes.writeNotes(user.id, goal.id, 'new', null, opts()))).toBe('stale_version')
        expect(await codeOf(notes.writeNotes(user.id, goal.id, 'new', 0, opts()))).toBe('stale_version')
        expect(await codeOf(notes.editNotes(user.id, goal.id, 0, [{ oldText: 'Lesson 1', newText: 'x' }], opts()))).toBe(
            'stale_version',
        )
        const partial = notes.editNotes(
            user.id,
            goal.id,
            1,
            [
                { oldText: 'Lesson 1', newText: 'Lesson 2' },
                { oldText: 'not there', newText: 'x' },
            ],
            opts(),
        )
        expect(await codeOf(partial)).toBe('no_match')
        expect(await notes.getNotes(user.id, goal.id, t.db)).toMatchObject({ version: 1, content: START })
    })

    it('reports an unchanged rewrite without saving', async () => {
        const goal = await newGoal()
        await notes.writeNotes(user.id, goal.id, START, null, opts())
        const same = await notes.writeNotes(user.id, goal.id, START, 1, opts())
        expect(same).toEqual({ content: START, version: 1, changed: false })
        expect((await goals.getGoal(user.id, goal.id, t.db)).version).toBe(2)
    })

    it('enforces the size limit by characters', async () => {
        const goal = await newGoal()
        // Exactly at the limit when counted by characters, though longer in UTF-16 units.
        const full = `END${'📝'.repeat(notes.NOTES_MAX_CHARS - 3)}`
        expect((await notes.writeNotes(user.id, goal.id, full, null, opts())).version).toBe(1)
        expect(await codeOf(notes.editNotes(user.id, goal.id, 1, [{ oldText: 'END', newText: 'END!' }], opts()))).toBe(
            'notes_too_long',
        )
        expect(await codeOf(notes.writeNotes(user.id, goal.id, `${full}!`, 1, opts()))).toBe('notes_too_long')
    })

    it('only changes notes of active goals', async () => {
        const goal = await newGoal()
        await goals.archiveGoal(user.id, goal.id, { db: t.db })
        expect(await codeOf(notes.writeNotes(user.id, goal.id, START, null, opts()))).toBe('goal_not_active')
    })

    it('saves initial notes with a new goal, and none for blank text', async () => {
        const goal = await newGoal({ notes: START })
        expect(await notes.getNotes(user.id, goal.id, t.db)).toMatchObject({ version: 1, content: START })
        expect(goal.version).toBe(1)

        const blank = await newGoal({ notes: '   ' })
        expect((await notes.getNotes(user.id, blank.id, t.db)).version).toBe(0)

        const tooLong = newGoal({ notes: 'x'.repeat(notes.NOTES_MAX_CHARS + 1) })
        expect(await codeOf(tooLong)).toBe('notes_too_long')
        expect(await goals.listGoals(user.id, {}, t.db)).toHaveLength(2)
    })

    it('returns the notes and their source conversation title with the goal detail', async () => {
        const goal = await newGoal()
        const session = await sessionRepo.insert({ userId: user.id, title: 'Kanji drills' }, t.db)
        await notes.writeNotes(user.id, goal.id, START, null, { db: t.db, source: { sessionId: session.id } })
        const detail = await dossiers.getGoalDetail(user.id, goal.id, t.db)
        expect(detail.notes).toMatchObject({ version: 1, content: START, sourceSessionId: session.id })
        expect(detail.sessionTitles).toEqual({ [session.id]: 'Kanji drills' })

        await notes.writeNotes(user.id, goal.id, 'From elsewhere', 1, { db: t.db, source: { sessionId: 'gone' } })
        expect((await dossiers.getGoalDetail(user.id, goal.id, t.db)).sessionTitles).toEqual({})
    })

    it('renders the notes in the dossier above the timeline', async () => {
        const goal = await newGoal({ notes: START })
        const text = renderDossier(await dossiers.getDossier(user.id, goal.id, t.db))
        expect(text).toContain(`Notes (version 1; change them with edit_notes, base_version 1):\n~~~~~\n${START}\n~~~~~`)
        expect(text.indexOf('Notes (version 1')).toBeLessThan(text.indexOf('Timeline (latest first):'))
    })
})

describe('notes tools', () => {
    let handlers: ReturnType<typeof createGoalHandlers>

    beforeEach(() => {
        handlers = createGoalHandlers(t.db)
    })

    function call(name: string, args: Record<string, unknown>) {
        return handlers[name]!(args, { signal: new AbortController().signal, runId: 'r1', sessionId: 's1', userId: user.id })
    }

    it('reads notes with line numbers and the version', async () => {
        const goal = await newGoal({ notes: START })
        const out = await call('read_notes', { goal_id: goal.id })
        expect(out.result).toMatchObject({ goal_id: goal.id, version: 1, max_chars: notes.NOTES_MAX_CHARS })
        expect((out.result as { notes: string }).notes.split('\n')[1]).toBe('2\t- Lesson 1')
        expect(isMemoryWrite('read_notes', true, out.result)).toBe(false)
    })

    it('edits notes, counts as a memory write, and shows what changed', async () => {
        const goal = await newGoal({ notes: START })
        const args = { goal_id: goal.id, base_version: 1, edits: [{ old_text: 'missed 1×', new_text: 'missed 2×' }] }
        const out = await call('edit_notes', args)
        expect(out.result).toMatchObject({ goal_id: goal.id, version: 2 })
        expect(out.goal).toEqual({ goalId: goal.id })
        expect(isMemoryWrite('edit_notes', true, out.result)).toBe(true)

        const display = describeToolCall({ name: 'edit_notes', arguments: args, result: out.result, ok: true, errorCode: null })
        expect(display).toMatchObject({
            label: 'Updated notes',
            fields: [
                { label: 'Was', value: 'missed 1×', tone: 'old' },
                { label: 'Now', value: 'missed 2×', tone: 'new' },
            ],
        })
    })

    it('maps a failed edit to invalid_argument with the reason', async () => {
        const goal = await newGoal({ notes: START })
        const args = { goal_id: goal.id, base_version: 1, edits: [{ old_text: 'nope', new_text: 'x' }] }
        const out = await call('edit_notes', args)
        expect(out.result).toMatchObject({ error: { code: 'invalid_argument', reason: 'no_match' } })
        const display = describeToolCall({ name: 'edit_notes', arguments: args, result: out.result, ok: false, errorCode: 'invalid_argument' })
        expect(display.error).toBe('The text to replace was not found in the notes')
    })

    it('writes notes, and reports a no-op without a write', async () => {
        const goal = await newGoal()
        const out = await call('write_notes', { goal_id: goal.id, content: START })
        expect(out.result).toMatchObject({ version: 1 })
        const same = await call('write_notes', { goal_id: goal.id, content: START, base_version: 1 })
        expect(same.result).toEqual({ goal_id: goal.id, note: expect.any(String) })
        expect(isMemoryWrite('write_notes', true, same.result)).toBe(false)
    })
})
