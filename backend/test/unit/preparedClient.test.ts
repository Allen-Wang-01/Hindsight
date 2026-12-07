import { describe, expect, it } from 'vitest'
import { withPreparedStatements } from '../../db/preparedClient.js'

interface FakeClient {
    calls: unknown[][]
    options: { parsers: Record<string, unknown> }
    unsafe: (...args: unknown[]) => string
    begin: (...args: unknown[]) => Promise<unknown>
    savepoint: (...args: unknown[]) => Promise<unknown>
}

function fakeClient(calls: unknown[][] = []): FakeClient {
    return {
        calls,
        options: { parsers: {} },
        unsafe: (...args) => {
            calls.push(args)
            return 'result'
        },
        begin: async (...args) => (args[args.length - 1] as (c: FakeClient) => unknown)(fakeClient(calls)),
        savepoint: async (...args) => (args[args.length - 1] as (c: FakeClient) => unknown)(fakeClient(calls)),
    }
}

describe('withPreparedStatements', () => {
    it('prepares queries that have parameters, keeping other options', () => {
        const raw = fakeClient()
        const client = withPreparedStatements(raw)
        client.unsafe('select $1', ['a'], { prepare: false, simple: false })
        expect(raw.calls).toEqual([['select $1', ['a'], { prepare: true, simple: false }]])
    })

    it('passes queries without parameters through unchanged', () => {
        const raw = fakeClient()
        const client = withPreparedStatements(raw)
        client.unsafe('select 1', [])
        client.unsafe('select 1')
        expect(raw.calls).toEqual([['select 1', []], ['select 1']])
    })

    it('wraps the scoped client inside transactions and savepoints', async () => {
        const raw = fakeClient()
        const client = withPreparedStatements(raw)
        await client.begin('isolation level repeatable read', async (tx: FakeClient) => {
            tx.unsafe('select $1', ['a'])
            await tx.savepoint(async (sp: FakeClient) => sp.unsafe('select $2', ['b']))
        })
        expect(raw.calls).toEqual([
            ['select $1', ['a'], { prepare: true }],
            ['select $2', ['b'], { prepare: true }],
        ])
    })

    it('exposes plain properties of the client', () => {
        const raw = fakeClient()
        const client = withPreparedStatements(raw)
        client.options.parsers['114'] = 'x'
        expect(raw.options.parsers['114']).toBe('x')
    })
})
