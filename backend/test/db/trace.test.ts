import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { llmTraces } from '../../db/legacy/llmTraces.js'
import { createTestDb, type TestDb } from '../helpers/testDb.js'

vi.mock('../../db/client.js', () => ({ pg: {}, closeDb: async () => {} }))

const { insertTrace } = await import('../../lib/trace.js')

let t: TestDb

beforeAll(async () => {
    t = await createTestDb()
    await t.createLlmTraces()
})

afterAll(async () => {
    await t.close()
})

beforeEach(async () => {
    await t.db.delete(llmTraces)
})

describe('insertTrace', () => {
    it('writes every field to its column', async () => {
        await insertTrace(
            {
                userId: 'user-1',
                recordId: 'record-1',
                callSite: 'agent_turn',
                callType: 'completion',
                model: 'gpt-test',
                promptVersion: 'v1',
                schemaVersion: 's1',
                pricingVersion: 'p1',
                runId: 'run-1',
                turnIndex: 2,
                stopReason: 'model_done',
                input: { prompt: 'hi' },
                output: 'hello',
                inputChars: 12,
                inputHash: 'abc',
                reasoning: 'thinking',
                toolCalls: [{ name: 'search', ok: true }],
                retrievalHits: [{ record_id: 'r', similarity: 0.5 }],
                inputTokens: 100,
                outputTokens: 20,
                totalTokens: 120,
                costUsd: 0.0000012345,
                latencyMs: 900,
                firstTokenMs: 150,
                status: 'ok',
                extra: { sessionId: 'session-1' },
            },
            t.db,
        )

        const [row] = await t.db.select().from(llmTraces)
        expect(row).toMatchObject({
            userId: 'user-1',
            recordId: 'record-1',
            callSite: 'agent_turn',
            callType: 'completion',
            model: 'gpt-test',
            promptVersion: 'v1',
            schemaVersion: 's1',
            pricingVersion: 'p1',
            runId: 'run-1',
            turnIndex: 2,
            stopReason: 'model_done',
            input: { prompt: 'hi' },
            output: 'hello',
            inputChars: 12,
            inputHash: 'abc',
            reasoning: 'thinking',
            toolCalls: [{ name: 'search', ok: true }],
            retrievalHits: [{ record_id: 'r', similarity: 0.5 }],
            inputTokens: 100,
            outputTokens: 20,
            totalTokens: 120,
            costUsd: 0.0000012345,
            latencyMs: 900,
            firstTokenMs: 150,
            status: 'ok',
            error: null,
            extra: { sessionId: 'session-1' },
        })
        expect(row?.id).toMatch(/^[0-9a-f-]{36}$/)
        expect(row?.createdAt).toBeInstanceOf(Date)
    })

    it('leaves omitted fields NULL', async () => {
        await insertTrace(
            { callSite: 'x', callType: 'embedding', model: 'm', status: 'error', error: 'boom' },
            t.db,
        )

        const [row] = await t.db.select().from(llmTraces)
        expect(row).toMatchObject({ status: 'error', error: 'boom', input: null, costUsd: null, extra: null })
    })

    it('never throws when the insert fails', async () => {
        await expect(
            // callSite is NOT NULL, so the insert is rejected.
            insertTrace({ callType: 'completion', model: 'm', status: 'ok' } as never, t.db),
        ).resolves.toBeUndefined()
        expect(await t.db.select().from(llmTraces)).toHaveLength(0)
    })
})
