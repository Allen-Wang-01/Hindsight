import { describe, expect, it, vi } from 'vitest'

const { startTraceMock, finishMock } = vi.hoisted(() => {
    const finishMock = vi.fn(async () => {})
    const startTraceMock = vi.fn(() => ({ markFirstToken: () => {}, finish: finishMock, fail: async () => {} }))
    return { startTraceMock, finishMock }
})

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))
vi.mock('../../lib/trace.js', () => ({
    startTrace: startTraceMock,
    hashInput: (text: string) => `sha256-${text.length}`,
}))

const { cleanTitle, fallbackTitle, generateTitle, needsReply, TITLE_CALL_SITE, TITLE_MAX_CHARS } = await import(
    '../../services/sessionTitleService.js'
)
type TitleClient = import('../../services/sessionTitleService.js').TitleClient

function fakeClient(answer: string | Error) {
    const create = vi.fn<TitleClient['responses']['create']>(async () => {
        if (answer instanceof Error) throw answer
        return { output_text: answer, usage: { input_tokens: 40, output_tokens: 8 } }
    })
    return { client: { responses: { create } } as TitleClient, create }
}

const BASE = { userId: 'u1', sessionId: 's1', trace: false }

describe('fallbackTitle', () => {
    it('keeps a short message on one line', () => {
        expect(fallbackTitle('  plan my\n JLPT  study ')).toBe('plan my JLPT study')
    })

    it('cuts a long message to the title length', () => {
        const title = fallbackTitle('a'.repeat(100))
        expect([...title]).toHaveLength(TITLE_MAX_CHARS)
        expect(title.endsWith('…')).toBe(true)
    })

    it('counts characters, not UTF-16 units', () => {
        expect(fallbackTitle('学'.repeat(60))).toBe('学'.repeat(60))
    })
})

describe('needsReply', () => {
    it('is true for a greeting and false for a real opening', () => {
        expect(needsReply('hi')).toBe(true)
        expect(needsReply('你好')).toBe(true)
        expect(needsReply('I want to pass JLPT N3')).toBe(false)
    })
})

describe('cleanTitle', () => {
    it('strips quotes, trailing punctuation and extra lines', () => {
        expect(cleanTitle('"JLPT N3 study plan."\nmore')).toBe('JLPT N3 study plan')
        expect(cleanTitle('「日语 N3 备考」。')).toBe('日语 N3 备考')
    })

    it('returns null for an empty answer', () => {
        expect(cleanTitle('  \n ')).toBeNull()
        expect(cleanTitle('""')).toBeNull()
    })
})

describe('generateTitle', () => {
    it("returns the model's cleaned title from the first message alone", async () => {
        const { client, create } = fakeClient('"JLPT N3 plan"')
        const title = await generateTitle({ ...BASE, firstMessage: 'I want to pass JLPT N3', client })
        expect(title).toBe('JLPT N3 plan')
        expect(create.mock.calls[0]![0].input).toBe('User: I want to pass JLPT N3')
    })

    it('includes the reply when given one', async () => {
        const { client, create } = fakeClient('Greeting')
        await generateTitle({ ...BASE, firstMessage: 'hi', reply: 'Hello! What are you working on?', client })
        expect(create.mock.calls[0]![0].input).toContain('Assistant: Hello!')
    })

    it('falls back to the truncated message when the call fails or answers nothing', async () => {
        expect(await generateTitle({ ...BASE, firstMessage: 'Plan my week', client: fakeClient(new Error('down')).client })).toBe(
            'Plan my week',
        )
        expect(await generateTitle({ ...BASE, firstMessage: 'Plan my week', client: fakeClient('  ').client })).toBe(
            'Plan my week',
        )
    })

    it('traces the call under its call site', async () => {
        await generateTitle({ ...BASE, trace: true, firstMessage: 'Plan my week', client: fakeClient('Weekly plan').client })
        expect(startTraceMock).toHaveBeenCalledWith(
            expect.objectContaining({ callSite: TITLE_CALL_SITE, recordId: 's1', userId: 'u1' }),
        )
        expect(finishMock).toHaveBeenCalledWith(
            expect.objectContaining({ output: 'Weekly plan', inputTokens: 40, outputTokens: 8 }),
        )
    })
})
