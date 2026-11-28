/**
 * Harness tests for the agent loop: deterministic, zero API calls, milliseconds.
 *
 * What they cover is the loop's own retry layer, not the model. The SDK stops
 * retrying once the response headers are in, so every failure scripted here is
 * one that reaches the loop as a half-delivered stream.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type OpenAI from 'openai';
import { createFaultPlan, parseFault } from '../../agent/faults.js';
import { toolNamesOf } from '../../agent/spec.js';
import { createEstimator } from '../../agent/context.js';
import { DEFAULT_BUDGET, runAgent } from '../../agent/loop.js';
import type { AgentClient, AgentLogger, StreamRetry } from '../../agent/loop.js';
import { buildEvidenceReviewSpec } from '../../agent/specs/evidenceReview.js';
import { TOOL_HANDLERS } from '../../agent/tools/stubs.js';
import type { FixtureInput } from '../../agent/tools/stubs.js';
import type { ToolContext } from '../../agent/tools/types.js';

type StreamEvent = OpenAI.Responses.ResponseStreamEvent;

const INPUT: FixtureInput = {
    id: 'test',
    note: 'harness fixture',
    evidence: {
        unit_type: 'dimension',
        unit: 'system design',
        outcome: 'partial',
        difficulty: 'medium',
        occurred_at: '2026-09-01T10:00:00Z',
        excerpt: 'Named token bucket but could not distinguish it from leaky bucket.',
    },
};

const SPEC = buildEvidenceReviewSpec(INPUT);

// Retries with no backoff: the delays are real behaviour, but waiting for them
// would make the suite slow without testing anything extra.
const NO_DELAY = [0, 0];

function textDelta(delta: string): StreamEvent {
    return { type: 'response.output_text.delta', delta } as unknown as StreamEvent;
}

/** A terminal event carrying a minimal Response the loop can parse. */
function terminal(
    type: 'response.completed' | 'response.incomplete' | 'response.failed',
    response: Record<string, unknown>
): StreamEvent {
    return { type, response: { output: [], ...response } } as unknown as StreamEvent;
}

function message(text: string): Record<string, unknown> {
    return { type: 'message', content: [{ type: 'output_text', text }] };
}

function functionCall(
    name: string,
    args: Record<string, unknown>,
    callId = 'call_1'
): Record<string, unknown> {
    return { type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args) };
}

/** A completed turn that narrates and then asks for one tool. */
function toolTurn(name: string, args: Record<string, unknown>, callId?: string): StreamEvent {
    return terminal('response.completed', {
        output: [message('Looking that up.'), functionCall(name, args, callId)],
    });
}

/** A completed turn that only narrates — the loop's intended exit. */
function finalTurn(text = 'Done.'): StreamEvent {
    return terminal('response.completed', { output: [message(text)] });
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

interface Attempt {
    events: StreamEvent[];
    /** Thrown after the events are yielded — a connection dying mid-stream. */
    thenThrow?: Error;
    /**
     * Called after the events are yielded, before the stream ends. Aborting
     * here reproduces what the SDK really does on cancellation: it swallows the
     * abort and the stream just stops, with no terminal event.
     */
    then?: () => void;
}

/** Replays one scripted attempt per call, so a retry gets the next script. */
function createFakeClient(attempts: Attempt[]): { client: AgentClient; calls: () => number } {
    let index = 0;
    const client: AgentClient = {
        responses: {
            create: async () => {
                const attempt = attempts[index++];
                if (!attempt) throw new Error('fake client ran out of scripted attempts');
                return (async function* () {
                    for (const event of attempt.events) yield event;
                    attempt.then?.();
                    if (attempt.thenThrow) throw attempt.thenThrow;
                })();
            },
        },
    };
    return { client, calls: () => index };
}

describe('runAgent stream retries', () => {
    it('retries a stream that dies mid-flight and keeps the recovered turn', async () => {
        const { client, calls } = createFakeClient([
            { events: [textDelta('Half a sen')], thenThrow: new Error('ECONNRESET') },
            {
                events: [
                    textDelta('The whole conclusion.'),
                    terminal('response.completed', { output: [message('The whole conclusion.')] }),
                ],
            },
        ]);
        const onStreamRetry = vi.fn<(retry: StreamRetry) => void>();

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            hooks: { onStreamRetry },
        });

        expect(calls()).toBe(2);
        expect(result.stopReason).toBe('model_done');
        expect(result.finalText).toBe('The whole conclusion.');
        // One turn, two model calls — the dead attempt is not a turn of its own.
        expect(result.totals.turns).toBe(1);
        expect(result.turns[0]?.attempts).toBe(2);

        // The renderer has already printed the half sentence and has to be told
        // how much of it to drop.
        expect(onStreamRetry).toHaveBeenCalledTimes(1);
        const retry = onStreamRetry.mock.calls[0]?.[0];
        expect(retry?.attempt).toBe(1);
        expect(retry?.discardedChars).toBe('Half a sen'.length);
        expect(retry?.reason).toContain('stream interrupted');
    });

    it('retries a stream that ends without a terminal event', async () => {
        const { client, calls } = createFakeClient([
            { events: [textDelta('cut off')] },
            { events: [terminal('response.completed', { output: [message('Done.')] })] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(calls()).toBe(2);
        expect(result.turns[0]?.attempts).toBe(2);
        expect(result.finalText).toBe('Done.');
    });

    it('retries a response that comes back failed', async () => {
        const { client, calls } = createFakeClient([
            {
                events: [
                    terminal('response.failed', {
                        error: { code: 'server_error', message: 'upstream blew up' },
                    }),
                ],
            },
            { events: [terminal('response.completed', { output: [message('Done.')] })] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(calls()).toBe(2);
        expect(result.turns[0]?.attempts).toBe(2);
    });

    it('throws once the retries are exhausted', async () => {
        const { client, calls } = createFakeClient([
            { events: [], thenThrow: new Error('ECONNRESET') },
            { events: [], thenThrow: new Error('ECONNRESET') },
            { events: [], thenThrow: new Error('ECONNRESET') },
        ]);

        await expect(
            runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY })
        ).rejects.toThrow(/gave up after 3 attempts/);

        // Three attempts, not four: the delay list sets the ceiling.
        expect(calls()).toBe(3);
    });

    it('does not retry a truncated response', async () => {
        const { client, calls } = createFakeClient([
            {
                events: [
                    textDelta('Half a sen'),
                    terminal('response.incomplete', {
                        output: [message('Half a sen')],
                        incomplete_details: { reason: 'max_output_tokens' },
                    }),
                ],
            },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        // Retrying would hit the same ceiling and bill for it twice.
        expect(calls()).toBe(1);
        expect(result.stopReason).toBe('incomplete');
        expect(result.stopDetail).toBe('max_output_tokens');
        expect(result.turns[0]?.attempts).toBe(1);
    });
});

describe('runAgent cancellation', () => {
    it('stops mid-stream and returns a result instead of throwing', async () => {
        const controller = new AbortController();
        const { client, calls } = createFakeClient([
            // No terminal event after the abort — exactly what the SDK does.
            { events: [textDelta('Half a sen')], then: () => controller.abort() },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            signal: controller.signal,
        });

        expect(result.stopReason).toBe('aborted');
        // A cancelled stream is indistinguishable from an interrupted one, so
        // this is the assertion that keeps cancelling from buying three retries.
        expect(calls()).toBe(1);
        // The turn was in flight: no usage, no conclusion, so it is not a turn.
        expect(result.totals.turns).toBe(0);
        expect(result.totals.costUsd).toBe(0);
    });

    it('keeps the turn already paid for and skips the tool it had not started', async () => {
        const controller = new AbortController();
        const { client, calls } = createFakeClient([
            {
                events: [
                    terminal('response.completed', {
                        output: [
                            message('Checking the history.'),
                            functionCall('get_unit_history', {
                                unit_type: 'dimension',
                                unit: 'system design',
                            }),
                        ],
                    }),
                ],
            },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            signal: controller.signal,
            // Cancelled after the turn completed, before its tool call runs.
            hooks: { onTurnEnd: () => controller.abort() },
        });

        expect(result.stopReason).toBe('aborted');
        expect(calls()).toBe(1);
        // The turn happened and was billed, so it stays on the bill.
        expect(result.totals.turns).toBe(1);
        expect(result.totals.toolCalls).toBe(0);
        expect(result.turns[0]?.toolCalls).toEqual([]);
    });

    it('makes no model call at all when the signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        const { client, calls } = createFakeClient([{ events: [finalTurn()] }]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            signal: controller.signal,
        });

        expect(calls()).toBe(0);
        expect(result.stopReason).toBe('aborted');
        expect(result.totals.turns).toBe(0);
    });
});

describe('runAgent tool failures', () => {
    it('converts a throwing tool into an internal ToolError', async () => {
        vi.spyOn(TOOL_HANDLERS, 'get_topic_distribution').mockRejectedValue(
            new Error('connection pool exhausted')
        );
        const { client } = createFakeClient([
            { events: [toolTurn('get_topic_distribution', { window: '90d' })] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        // The run survives: the contract says tools return errors, so a throw
        // is converted rather than propagated.
        expect(result.stopReason).toBe('model_done');
        const call = result.turns[0]?.toolCalls[0];
        expect(call?.ok).toBe(false);
        expect(call?.errorCode).toBe('internal');
    });

    it('times a hanging tool out and aborts its signal', async () => {
        let captured: ToolContext | undefined;
        vi.spyOn(TOOL_HANDLERS, 'search_records').mockImplementation(async (_args, ctx) => {
            captured = ctx;
            return new Promise(() => {});
        });
        const { client } = createFakeClient([
            { events: [toolTurn('search_records', { query: 'rate limiting' })] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            toolTimeoutMs: 20,
        });

        expect(result.turns[0]?.toolCalls[0]?.errorCode).toBe('timeout');
        // Freeing the loop is not enough — the query has to be told to stop.
        expect(captured?.signal.aborted).toBe(true);
    });

    it('passes runId and the tool context to the handler', async () => {
        const handler = vi.spyOn(TOOL_HANDLERS, 'get_record');
        const { client } = createFakeClient([
            { events: [toolTurn('get_record', { record_id: '66a1f0c2e4b09a1d3c5f7a01' })] },
            { events: [finalTurn()] },
        ]);

        await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            runId: 'run-ctx',
            toolContext: { userId: 'user-1', sessionId: 'session-1' },
        });

        expect(handler.mock.calls[0]?.[1]).toMatchObject({
            runId: 'run-ctx',
            userId: 'user-1',
            sessionId: 'session-1',
        });
    });

    it('answers a repeated call with duplicate_call and does not run the tool twice', async () => {
        const handler = vi.spyOn(TOOL_HANDLERS, 'get_record');
        const args = { record_id: '66a1f0c2e4b09a1d3c5f7a01' };
        const { client } = createFakeClient([
            { events: [toolTurn('get_record', args, 'call_1')] },
            { events: [toolTurn('get_record', args, 'call_2')] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(handler).toHaveBeenCalledTimes(1);
        expect(result.turns[0]?.toolCalls[0]?.ok).toBe(true);

        const repeat = result.turns[1]?.toolCalls[0];
        expect(repeat?.ok).toBe(false);
        expect(repeat?.errorCode).toBe('duplicate_call');
        // Still billed against the ceiling, so a looping model still terminates.
        expect(result.totals.toolCalls).toBe(2);
    });

    it('lets a failed call be retried instead of calling it a duplicate', async () => {
        const args = { record_id: '66a1f0c2e4b09a1d3c5f7a01' };
        const { client } = createFakeClient([
            { events: [toolTurn('get_record', args, 'call_1')] },
            { events: [toolTurn('get_record', args, 'call_2')] },
            { events: [finalTurn()] },
        ]);

        vi.stubEnv('AGENT_FAULT_INJECTION', 'on');
        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            faults: createFaultPlan([{ kind: 'tool-error', code: 'invalid_argument' }]),
        });

        expect(result.turns[0]?.toolCalls[0]?.errorCode).toBe('invalid_argument');
        // The retry runs the tool for real; a failed call left no result to reuse.
        expect(result.turns[1]?.toolCalls[0]?.ok).toBe(true);
    });

    it('matches duplicates regardless of argument key order', async () => {
        const handler = vi.spyOn(TOOL_HANDLERS, 'get_unit_history');
        const { client } = createFakeClient([
            { events: [toolTurn('get_unit_history', { unit_type: 'dimension', unit: 'system design' })] },
            { events: [toolTurn('get_unit_history', { unit: 'system design', unit_type: 'dimension' })] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(handler).toHaveBeenCalledTimes(1);
        expect(result.turns[1]?.toolCalls[0]?.errorCode).toBe('duplicate_call');
    });
});

/** A call whose argument string is whatever the model emitted, valid or not. */
function rawToolTurn(name: string, rawArguments: string, callId = 'call_1'): StreamEvent {
    return terminal('response.completed', {
        output: [
            message('Looking that up.'),
            { type: 'function_call', call_id: callId, name, arguments: rawArguments },
        ],
    });
}

/**
 * What a model gets wrong on its own. Nothing is injected here — the arguments
 * are really malformed, so they take the same path a production mistake would.
 */
describe('runAgent malformed tool calls', () => {
    it('turns unparseable arguments into invalid_argument and runs no tool', async () => {
        const handler = vi.spyOn(TOOL_HANDLERS, 'get_record');
        const { client } = createFakeClient([
            { events: [rawToolTurn('get_record', '{"record_id": "66a1f0c2e4b0') ] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        const call = result.turns[0]?.toolCalls[0];
        expect(call?.errorCode).toBe('invalid_argument');
        expect(handler).not.toHaveBeenCalled();
        // The raw string is kept, not a parse-failure placeholder: phase 5
        // counts these, and what the model actually emitted is the evidence.
        expect(call?.arguments).toBe('{"record_id": "66a1f0c2e4b0');
        expect(result.stopReason).toBe('model_done');
    });

    it('answers a tool that does not exist with not_found and keeps going', async () => {
        const { client } = createFakeClient([
            { events: [toolTurn('get_user_profile', { user_id: 'me' })] },
            { events: [finalTurn('Concluding without it.')] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(result.turns[0]?.toolCalls[0]?.errorCode).toBe('not_found');
        expect(result.stopReason).toBe('model_done');
        expect(result.finalText).toBe('Concluding without it.');
    });

    it('runs the corrected call after the tool rejected the first one', async () => {
        const { client } = createFakeClient([
            // 'skill' is not a unit_type; the stub rejects it for real.
            { events: [toolTurn('get_unit_history', { unit_type: 'skill', unit: 'system design' }, 'call_1')] },
            { events: [toolTurn('get_unit_history', { unit_type: 'dimension', unit: 'system design' }, 'call_2')] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(result.turns[0]?.toolCalls[0]?.errorCode).toBe('invalid_argument');
        const corrected = result.turns[1]?.toolCalls[0];
        expect(corrected?.ok).toBe(true);
        expect(corrected?.resultMeta?.count).toBeGreaterThan(0);
    });
});

describe('runAgent cost ceiling', () => {
    const USAGE = { usage: { input_tokens: 20_000, output_tokens: 5_000 } };

    it('forces convergence once the run has spent its budget', async () => {
        const { client, calls } = createFakeClient([
            {
                events: [
                    terminal('response.completed', {
                        output: [
                            message('Checking the history.'),
                            functionCall('get_unit_history', {
                                unit_type: 'dimension',
                                unit: 'system design',
                            }),
                        ],
                        ...USAGE,
                    }),
                ],
            },
            { events: [finalTurn('Concluding from what I have.')] },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            budget: { ...DEFAULT_BUDGET, maxCostUsd: 0.001 },
        });

        expect(result.stopReason).toBe('max_cost');
        // Two calls: the turn that spent the budget, then the convergence call
        // that still has to produce a conclusion.
        expect(calls()).toBe(2);
        expect(result.finalText).toBe('Concluding from what I have.');
        expect(result.totals.costUsd).toBeGreaterThan(0.001);
    });

    it('leaves the run alone when the ceiling is not reached', async () => {
        const { client } = createFakeClient([
            { events: [terminal('response.completed', { output: [message('Done.')], ...USAGE })] },
        ]);

        const result = await runAgent({ spec: SPEC, client, retryDelaysMs: NO_DELAY });

        expect(result.stopReason).toBe('model_done');
    });
});

describe('runAgent context ceiling', () => {
    /** A turn that reads a record, so there is a bulky result to compact away. */
    function recordTurn(recordId: string, callId: string): Attempt {
        return {
            events: [
                terminal('response.completed', {
                    output: [
                        message('Opening that record.'),
                        functionCall('get_record', { record_id: recordId }, callId),
                    ],
                }),
            ],
        };
    }

    /** Collects the stages the loop logged, so compaction can be asserted directly. */
    function createRecordingLogger(): { logger: AgentLogger; stages: string[] } {
        const stages: string[] = [];
        const record = (stage: string) => stages.push(stage);
        return { logger: { info: record, warn: record, error: record }, stages };
    }

    /**
     * The size of what the loop never compacts. Derived rather than hardcoded:
     * editing the system prompt must not break this test for unrelated reasons.
     */
    function preambleTokens(): number {
        return createEstimator().estimate(SPEC.preamble);
    }

    /** What one record's result costs, measured from the tool itself. */
    async function recordTokens(recordId: string): Promise<number> {
        const outcome = await TOOL_HANDLERS.get_record(
            { record_id: recordId },
            { signal: new AbortController().signal, runId: 'test-run' }
        );
        return createEstimator().estimate([
            {
                type: 'function_call_output',
                call_id: 'call_1',
                output: JSON.stringify(outcome.result),
            },
        ]);
    }

    /** Covers the narration and the function call that accompany a result. */
    const TURN_OVERHEAD_TOKENS = 200;

    it('compacts instead of stopping, and the run carries on', async () => {
        const { client, calls } = createFakeClient([
            recordTurn('66a1f0c2e4b09a1d3c5f7a01', 'call_1'),
            recordTurn('66a1f0c2e4b09a1d3c5f7a02', 'call_2'),
            { events: [finalTurn('Both records say the same thing.')] },
        ]);
        const { logger, stages } = createRecordingLogger();

        // Room for the preamble and exactly one record, so the second one does
        // not fit and the older one has to give way.
        const maxInputTokens =
            preambleTokens()
            + (await recordTokens('66a1f0c2e4b09a1d3c5f7a01'))
            + TURN_OVERHEAD_TOKENS;

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            logger,
            budget: { ...DEFAULT_BUDGET, maxInputTokens },
        });

        expect(stages).toContain('context_compacted');
        expect(result.stopReason).toBe('model_done');
        expect(calls()).toBe(3);
        expect(result.finalText).toBe('Both records say the same thing.');
    });

    it('forces convergence when even a compacted conversation will not fit', async () => {
        const { client, calls } = createFakeClient([
            { events: [finalTurn('Concluding from what I have.')] },
        ]);

        // Smaller than the preamble, so there is nothing compaction can give up.
        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            budget: { ...DEFAULT_BUDGET, maxInputTokens: 10 },
        });

        expect(result.stopReason).toBe('max_input_tokens');
        // The run still had to produce something: the convergence call.
        expect(calls()).toBe(1);
        expect(result.finalText).toBe('Concluding from what I have.');
    });
});

describe('fault injection', () => {
    it('checks a fault target against the tool names it is given', () => {
        expect(parseFault('tool-error:record_progress', ['record_progress'])).toEqual({
            kind: 'tool-error',
            tool: 'record_progress',
        });
        expect(() => parseFault('tool-error:record_progress', toolNamesOf(SPEC))).toThrow(
            /unknown tool "record_progress"/
        );
    });

    it('builds no plan while the env flag is off', () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', '');
        expect(createFaultPlan([{ kind: 'tool-error' }])).toBeNull();
    });

    it('fails one tool call, records it, and leaves the next one alone', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on');
        const args = { unit_type: 'dimension', unit: 'system design' };
        const { client } = createFakeClient([
            { events: [toolTurn('get_unit_history', args, 'call_1')] },
            { events: [toolTurn('get_topic_distribution', {}, 'call_2')] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            faults: createFaultPlan([
                { kind: 'tool-error', tool: 'get_unit_history', code: 'invalid_argument' },
            ]),
        });

        expect(result.turns[0]?.toolCalls[0]?.errorCode).toBe('invalid_argument');
        // Spent: the second tool call runs for real.
        expect(result.turns[1]?.toolCalls[0]?.ok).toBe(true);
        expect(result.injectedFaults).toEqual([
            { kind: 'tool-error', turn: 1, tool: 'get_unit_history', code: 'invalid_argument' },
        ]);
    });

    it('hangs a tool so the real timeout path ends it', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on');
        const { client } = createFakeClient([
            { events: [toolTurn('search_records', { query: 'rate limiting' })] },
            { events: [finalTurn()] },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            toolTimeoutMs: 20,
            faults: createFaultPlan([{ kind: 'tool-timeout', tool: 'search_records' }]),
        });

        expect(result.turns[0]?.toolCalls[0]?.errorCode).toBe('timeout');
        expect(result.injectedFaults[0]?.kind).toBe('tool-timeout');
    });

    it('kills one stream mid-flight and recovers on the retry', async () => {
        vi.stubEnv('AGENT_FAULT_INJECTION', 'on');
        const onStreamRetry = vi.fn<(retry: StreamRetry) => void>();
        const { client, calls } = createFakeClient([
            { events: [textDelta('A sentence long enough to be worth discarding when it dies.')] },
            { events: [finalTurn('The whole conclusion.')] },
        ]);

        const result = await runAgent({
            spec: SPEC,
            client,
            retryDelaysMs: NO_DELAY,
            hooks: { onStreamRetry },
            faults: createFaultPlan([{ kind: 'stream-interrupt', turn: 1 }]),
        });

        expect(calls()).toBe(2);
        expect(result.stopReason).toBe('model_done');
        expect(result.finalText).toBe('The whole conclusion.');
        expect(result.turns[0]?.attempts).toBe(2);
        expect(onStreamRetry).toHaveBeenCalledTimes(1);
        expect(result.injectedFaults).toEqual([{ kind: 'stream-interrupt', turn: 1 }]);
    });
});
