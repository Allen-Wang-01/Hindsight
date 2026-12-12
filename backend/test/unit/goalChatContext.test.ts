import { describe, expect, it, vi } from 'vitest'
import type { MessageToolCall } from '../../db/schema/index.js'
import type { MessageWithToolCalls } from '../../repositories/messageRepository.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { renderHistory } = await import('../../agent/context/history.js')
const { addToWorkingSet, renderWorkingSet } = await import('../../agent/context/workingSet.js')
const { renderActiveGoals } = await import('../../agent/context/activeGoals.js')
const { renderUserMemory } = await import('../../agent/context/userMemory.js')
const { buildGoalChatSpec, GOAL_CHAT_CALL_SITE } = await import('../../agent/specs/goalChat.js')
const { GOAL_CHAT_SYSTEM_PROMPT } = await import('../../agent/prompts/goalChat.js')

const T = new Date('2026-11-28T10:32:00Z')

function userMessage(id: string, content: string): MessageWithToolCalls {
    return {
        id,
        sessionId: 's1',
        role: 'user',
        content,
        runId: 'r',
        turns: null,
        stopReason: null,
        loadedGoals: null,
        occurredAt: T,
        createdAt: T,
        toolCalls: [],
    }
}

function toolCall(id: string, turn: number, seq: number, overrides: Partial<MessageToolCall> = {}): MessageToolCall {
    return {
        id,
        messageId: 'a',
        sessionId: 's1',
        turn,
        seq,
        name: 'record_progress',
        arguments: { goal_id: 'g1', summary: 'Studied' },
        result: { goal_id: 'g1', progress: { summary: 'Studied' } },
        ok: true,
        errorCode: null,
        goalId: 'g1',
        goalVersion: null,
        proposalId: null,
        durationMs: 5,
        occurredAt: T,
        ...overrides,
    }
}

function assistantMessage(
    id: string,
    turns: { turn: number; text: string }[],
    toolCalls: MessageToolCall[] = [],
    stopReason = 'model_done',
): MessageWithToolCalls {
    return {
        id,
        sessionId: 's1',
        role: 'assistant',
        content: turns.at(-1)?.text ?? '',
        runId: 'r',
        turns,
        stopReason,
        loadedGoals: null,
        occurredAt: T,
        createdAt: T,
        toolCalls,
    }
}

function contentOf(item: unknown): string {
    return (item as { content: string }).content
}

describe('renderHistory', () => {
    it('replays narration, tool calls and results in order, with time and dossier version', () => {
        const history = renderHistory([
            userMessage('u1', 'I studied an hour'),
            assistantMessage(
                'a1',
                [
                    { turn: 1, text: 'Let me check the goal.' },
                    { turn: 2, text: 'Recorded your hour.' },
                ],
                [
                    toolCall('c1', 1, 0, {
                        name: 'get_goal_dossier',
                        arguments: { goal_id: 'g1' },
                        result: { goal_id: 'g1', version: 5, dossier: 'Goal g1 (version 5)\nStatus: in_progress' },
                        goalVersion: 5,
                    }),
                    toolCall('c2', 2, 0, { ok: false, errorCode: 'invalid_argument', result: { error: { code: 'invalid_argument' } } }),
                ],
            ),
        ])

        expect(history.items).toHaveLength(2)
        expect(history.items[0]).toEqual({ role: 'user', content: '[sent 2026-11-28 10:32 UTC] I studied an hour' })
        expect(contentOf(history.items[1])).toBe(
            [
                '[turn 1] Let me check the goal.',
                '[tool call · 2026-11-28 10:32 UTC] get_goal_dossier {"goal_id":"g1"}',
                '[tool result · ok · dossier version 5] {"goal_id":"g1","version":5}\nGoal g1 (version 5)\nStatus: in_progress',
                '[turn 2] Recorded your hour.',
                '[tool call · 2026-11-28 10:32 UTC] record_progress {"goal_id":"g1","summary":"Studied"}',
                '[tool result · error invalid_argument] {"error":{"code":"invalid_argument"}}',
            ].join('\n'),
        )
        expect(history).toMatchObject({ messages: 2, omittedMessages: 0, omittedResults: 0 })
    })

    it('marks a reply that was cut short and keeps raw-string arguments', () => {
        const history = renderHistory([
            assistantMessage('a1', [{ turn: 1, text: 'Looking' }], [toolCall('c1', 1, 0, { arguments: '{bad json' })], 'aborted'),
        ])
        const text = contentOf(history.items[0])
        expect(text).toContain('record_progress {bad json')
        expect(text.endsWith('[this reply was cut short: aborted]')).toBe(true)
    })

    it('omits the oldest tool results first, then the oldest messages, never the last two', () => {
        const big = { blob: 'x'.repeat(4000) }
        const messages = [
            userMessage('u1', 'first'),
            assistantMessage('a1', [{ turn: 1, text: 'one' }], [toolCall('c1', 1, 0, { result: big })]),
            userMessage('u2', 'second'),
            assistantMessage('a2', [{ turn: 1, text: 'two' }], [toolCall('c2', 1, 0, { result: big })]),
        ]
        const estimate = (items: unknown[]) => JSON.stringify(items).length

        // Room for everything except the first big result.
        const full = renderHistory(messages, { estimate, budgetTokens: Number.MAX_SAFE_INTEGER }).estimatedTokens
        const trimmed = renderHistory(messages, { estimate, budgetTokens: full - 1000 })
        expect(trimmed).toMatchObject({ omittedResults: 1, omittedMessages: 0 })
        expect(contentOf(trimmed.items[1])).toContain('[result omitted to fit the context]')
        expect(contentOf(trimmed.items[3])).toContain('x'.repeat(100))

        // Too small even after omitting results: drop old messages, keep the last two.
        const tight = renderHistory(messages, { estimate, budgetTokens: 10 })
        expect(tight.omittedMessages).toBe(2)
        expect(tight.items[0]).toEqual({
            role: 'developer',
            content: '[2 earlier messages in this conversation omitted to fit the context]',
        })
        expect(tight.items.slice(1).map(contentOf)).toEqual([
            '[sent 2026-11-28 10:32 UTC] second',
            expect.stringContaining('x'.repeat(100)),
        ])
    })
})

describe('working set', () => {
    const entry = (goalId: string, version = 1) => ({ goalId, version, rendered: `dossier ${goalId}` })

    it('moves a re-used goal to the end and evicts the least recently used past the limit', () => {
        let entries = [entry('g1'), entry('g2'), entry('g3')]
        entries = addToWorkingSet(entries, entry('g1', 2)).entries
        expect(entries.map((e) => e.goalId)).toEqual(['g2', 'g3', 'g1'])
        expect(entries[2]?.version).toBe(2)

        const added = addToWorkingSet(entries, entry('g4'), 3)
        expect(added.entries.map((e) => e.goalId)).toEqual(['g3', 'g1', 'g4'])
        expect(added.evicted).toEqual(['g2'])
    })

    it('renders an empty set and a loaded one', () => {
        expect(renderWorkingSet([])).toMatch(/empty/)
        const text = renderWorkingSet([entry('g1'), entry('g2')])
        expect(text).toMatch(/CURRENT version/)
        expect(text).toContain('dossier g1\n\ndossier g2')
    })
})

describe('renderActiveGoals', () => {
    it('lists each goal with its main status reason and open blockers', () => {
        const text = renderActiveGoals(
            [
                {
                    goalId: 'g1',
                    title: 'JLPT N3',
                    type: 'learning',
                    status: {
                        status: 'off_track',
                        reasons: [
                            { code: 'goal_overdue', dueDate: '2026-11-20', daysOverdue: 8 },
                            { code: 'idle', idleDays: 9, threshold: 7, since: 'progress' },
                        ],
                    },
                    openBlockers: ['Tired after work'],
                },
                { goalId: 'g2', title: 'Ship v1', type: 'project', status: { status: 'in_progress', reasons: [] }, openBlockers: [] },
            ],
            25,
            T,
        )
        expect(text.split('\n')).toEqual([
            'Current time: 2026-11-28 10:32 UTC',
            '',
            'Active goals:',
            '- g1 "JLPT N3" (learning) · off_track: goal is 8 days past its due date 2026-11-20 (+1 more) · blockers: "Tired after work"',
            '- g2 "Ship v1" (project) · in_progress',
            '  ...and 23 more active goals not listed',
        ])
        expect(renderActiveGoals([], 0, T)).toContain('(none yet)')
    })
})

describe('renderUserMemory', () => {
    const memory = (id: string, kind: 'fact' | 'preference' | 'context', content: string, validUntil: string | null = null) =>
        ({ id, kind, content, validUntil }) as Parameters<typeof renderUserMemory>[0][number]

    it('lists one line per memory with id, kind and end date', () => {
        const text = renderUserMemory([
            memory('m1', 'preference', 'Studies best in the morning'),
            memory('m2', 'context', 'Traveling for work', '2026-12-20'),
        ])
        expect(text.split('\n')).toEqual([
            'About the user (remembered across conversations; ids for update_memory / forget):',
            '- m1 [preference] Studies best in the morning',
            '- m2 [context, until 2026-12-20] Traveling for work',
        ])
    })

    it('says so when nothing is remembered', () => {
        expect(renderUserMemory([])).toBe('About the user: nothing remembered about the user yet.')
    })
})

describe('buildGoalChatSpec', () => {
    it('orders the preamble prompt, skills, user memory, history, active goals, proposals, working set, then the new message', () => {
        const spec = buildGoalChatSpec({
            skillsText: 'SKILLS',
            userMemoryText: 'ABOUT',
            history: [{ role: 'user', content: 'old' }],
            activeGoalsText: 'ACTIVE',
            proposalsText: 'PROPOSALS',
            workingSetText: 'WORKING',
            userMessage: 'new',
            sessionId: 's1',
        })
        expect(spec.preamble.map(contentOf)).toEqual([
            GOAL_CHAT_SYSTEM_PROMPT,
            'SKILLS',
            'ABOUT',
            'old',
            'ACTIVE',
            'PROPOSALS',
            'WORKING',
            'new',
        ])
        expect(spec.preamble.at(-1)).toEqual({ role: 'user', content: 'new' })
        expect(spec).toMatchObject({ callSite: GOAL_CHAT_CALL_SITE, promptVersion: 'goal-v7', name: 'goal_chat' })
        expect(spec.budget).toEqual({ maxTurns: 8, maxToolCalls: 12, maxInputTokens: 300_000, maxCostUsd: 0.2 })
        expect(spec.traceInput.input).toEqual({ sessionId: 's1', message: 'new' })
        expect(Object.keys(spec.handlers)).toHaveLength(24)
    })

    it('puts the feed card between proposals and the working set when there is one', () => {
        const spec = buildGoalChatSpec({
            skillsText: 'SKILLS',
            userMemoryText: 'ABOUT',
            history: [],
            activeGoalsText: 'ACTIVE',
            proposalsText: 'PROPOSALS',
            feedOriginText: 'CARD',
            workingSetText: 'WORKING',
            userMessage: 'new',
            sessionId: 's1',
        })
        expect(spec.preamble.map(contentOf).slice(-4)).toEqual(['PROPOSALS', 'CARD', 'WORKING', 'new'])
    })
})
