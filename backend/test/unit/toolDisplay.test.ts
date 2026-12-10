import { describe, expect, it } from 'vitest'
import { describeToolCall, toolLabel } from '../../agent/toolDisplay.js'

function call(name: string, args: unknown, result: unknown, ok = true, errorCode: string | null = null) {
    return describeToolCall({ name, arguments: args, result, ok, errorCode })
}

describe('describeToolCall', () => {
    it('summarises writes from their arguments and results', () => {
        expect(call('record_progress', { goal_id: 'g1', summary: 'Studied 2h', occurred_at: '2026-12-01' }, {})).toEqual({
            label: 'Recorded progress',
            target: 'Studied 2h',
            fields: [{ label: 'Date', value: '2026-12-01' }],
            error: null,
        })
        expect(
            call(
                'create_goal',
                { type: 'learning', title: 'JLPT N3', due_date: '2027-07-05', milestones: [{}], todos: [{}, {}] },
                { goal_id: 'g1' },
            ),
        ).toMatchObject({
            label: 'Created goal',
            target: 'JLPT N3',
            fields: [
                { label: 'Type', value: 'learning' },
                { label: 'Due date', value: '2027-07-05' },
                { label: 'Plan', value: '1 milestone, 2 todos' },
            ],
        })
        expect(call('set_todo_status', { status: 'done' }, { todo: { title: 'Kanji' } })).toMatchObject({
            label: 'Checked off todo',
            target: 'Kanji',
        })
    })

    it('reads the goal title from a dossier', () => {
        const result = { goal_id: 'g1', version: 3, dossier: 'Goal g1 (version 3) · learning · "JLPT N3"\nStatus: in_progress' }
        expect(call('get_goal_dossier', { goal_id: 'g1' }, result)).toMatchObject({
            label: 'Read goal',
            target: 'JLPT N3',
            fields: [{ label: 'Version', value: '3' }],
        })
    })

    it('shows what waits for confirmation and what was applied at once', () => {
        const result = {
            goal_id: 'g1',
            goal: { title: 'JLPT N3' },
            pending_confirmation: { proposal_id: 'p1', changes: ['due date: none → 2027-12-01'] },
        }
        expect(call('update_goal', { goal_id: 'g1', baseline: 'N4', due_date: '2027-12-01' }, result)).toEqual({
            label: 'Updated goal',
            target: 'JLPT N3',
            fields: [
                { label: 'Baseline', value: 'N4' },
                { label: 'Waiting for confirmation', value: 'due date: none → 2027-12-01' },
            ],
            error: null,
        })
        expect(
            call('set_goal_lifecycle', { action: 'archive' }, { goal_id: 'g1', pending_confirmation: { changes: ['archive the goal'] } }),
        ).toMatchObject({ label: 'Proposed archiving the goal' })
        expect(call('resolve_proposal', {}, { outcome: 'stale', changes: ['mark the goal completed'] }).fields).toEqual([
            { label: 'Changes', value: 'mark the goal completed' },
            { label: 'Why', value: 'The goal changed after it was proposed' },
        ])
    })

    it('explains failures in plain words', () => {
        const notActive = { error: { code: 'invalid_argument', reason: 'goal_not_active', message: 'Goal is completed' } }
        expect(call('add_todo', { title: 'More' }, notActive, false, 'invalid_argument')).toEqual({
            label: 'Added todo',
            target: 'More',
            fields: [],
            error: 'The goal is no longer active',
        })
        const missing = { error: { code: 'not_found', message: 'milestone not found: m1' } }
        expect(call('complete_milestone', {}, missing, false, 'not_found').error).toBe('The milestone was not found')
        expect(call('record_progress', {}, { error: { code: 'timeout' } }, false, 'timeout').error).toBe(
            'It took too long and was stopped',
        )
    })

    it('lists history search hits without scores, and keeps the query on failure', () => {
        const result = {
            query: 'exam date',
            count: 1,
            results: [
                {
                    kind: 'conversation',
                    date: '2026-11-03',
                    summary: 'Moved the exam to December.',
                    relatedness: 'strong',
                    goal_id: null,
                    goal_title: null,
                    session_id: 's1',
                    session_title: 'Exam date',
                },
            ],
        }
        expect(call('search_history', { query: 'exam date' }, result)).toEqual({
            label: 'Searched history',
            target: 'exam date',
            fields: [{ label: 'Found', value: '1' }],
            error: null,
            hits: [
                {
                    kind: 'conversation',
                    date: '2026-11-03',
                    summary: 'Moved the exam to December.',
                    relatedness: 'strong',
                    goalId: null,
                    goalTitle: null,
                    sessionId: 's1',
                    sessionTitle: 'Exam date',
                },
            ],
        })
        const failed = call('search_history', { query: 'exam date' }, { error: { code: 'internal', message: 'x' } }, false, 'internal')
        expect(failed).toMatchObject({ label: 'Searched history', target: 'exam date', error: 'Something went wrong on the server' })
        expect(failed.hits).toBeUndefined()
    })

    it('describes user memory writes', () => {
        const memory = { memory_id: 'm1', kind: 'context', content: 'Traveling for work', valid_until: '2026-12-20' }
        expect(call('remember', { kind: 'context', content: 'Traveling for work' }, { memory })).toEqual({
            label: 'Remembered',
            target: 'Traveling for work',
            fields: [
                { label: 'Kind', value: 'context' },
                { label: 'Until', value: '2026-12-20' },
            ],
            error: null,
        })
        expect(
            call(
                'update_memory',
                { memory_id: 'm1', content: 'Studies in the evening' },
                {
                    memory: { memory_id: 'm1', kind: 'preference', content: 'Studies in the evening', valid_until: null },
                    before: { kind: 'preference', content: 'Studies in the morning', valid_until: null },
                },
            ),
        ).toEqual({
            label: 'Updated memory',
            target: 'Studies in the evening',
            fields: [{ label: 'Was', value: 'Studies in the morning' }],
            error: null,
        })
        expect(call('forget', { memory_id: 'm1' }, { forgotten: memory })).toMatchObject({
            label: 'Forgot',
            target: 'Traveling for work',
        })
        const full = call(
            'remember',
            { kind: 'fact', content: 'Has a cat' },
            { error: { code: 'invalid_argument', message: 'x', reason: 'memory_full' } },
            false,
            'invalid_argument',
        )
        expect(full).toMatchObject({ label: 'Remembered', target: 'Has a cat', error: expect.stringContaining('Memory is full') })
    })

    it('shows a progress correction as Was / Now', () => {
        const before = { event_id: 'p1', summary: '2 rounds, 6/8', occurred_at: '2026-12-10T08:00:00.000Z' }
        expect(
            call('correct_progress', { summary: '2 rounds, 5/8' }, { before, progress: { ...before, summary: '2 rounds, 5/8' } }),
        ).toMatchObject({
            label: 'Corrected progress',
            target: null,
            fields: [
                { label: 'Was', value: '2 rounds, 6/8', tone: 'old' },
                { label: 'Now', value: '2 rounds, 5/8', tone: 'new' },
            ],
        })
        expect(
            call('correct_progress', {}, { before, progress: { ...before, occurred_at: '2026-12-09T12:00:00.000Z' } }),
        ).toMatchObject({ target: '2 rounds, 6/8', fields: [{ label: 'Date', value: '2026-12-10 → 2026-12-09' }] })
        expect(call('correct_progress', { summary: 'x' }, { progress: { summary: 'x' } })).toMatchObject({
            target: 'x',
            fields: [{ label: 'Now reads', value: 'x' }],
        })
    })

    it('labels a running record_progress from its arguments', () => {
        expect(toolLabel('record_progress', '{"goal_id":"g1","summary":"s"}')).toBe('Recorded progress')
        expect(toolLabel('record_progress', '{"goal_id":"g1","summary":"s","continue_progress_id":"p1"}')).toBe('Updated progress')
        expect(toolLabel('record_progress', '{not json')).toBe('Recorded progress')
        expect(toolLabel('record_progress', { continue_progress_id: 'p1' })).toBe('Updated progress')
    })

    it('falls back to the tool name for unknown tools', () => {
        expect(toolLabel('search_records')).toBe('search_records')
        expect(call('search_records', {}, {})).toMatchObject({ label: 'search_records', fields: [] })
    })
})
