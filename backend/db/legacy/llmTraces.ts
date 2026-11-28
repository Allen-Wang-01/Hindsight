import { index, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

// Describes the existing llm_traces table (SQL/llm_traces.sql). Kept outside db/schema/ so drizzle-kit never manages it.
export const llmTraces = pgTable(
    'llm_traces',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

        userId: text('user_id'),
        recordId: text('record_id'),
        callSite: text('call_site').notNull(),
        callType: text('call_type').notNull(),

        model: text('model').notNull(),
        promptVersion: text('prompt_version'),
        schemaVersion: text('schema_version'),
        pricingVersion: text('pricing_version'),

        input: jsonb('input'),
        output: text('output'),
        inputChars: integer('input_chars'),
        inputHash: text('input_hash'),
        reasoning: text('reasoning'),
        toolCalls: jsonb('tool_calls'),
        retrievalHits: jsonb('retrieval_hits'),

        inputTokens: integer('input_tokens'),
        outputTokens: integer('output_tokens'),
        totalTokens: integer('total_tokens'),
        costUsd: numeric('cost_usd', { precision: 16, scale: 10, mode: 'number' }),
        latencyMs: integer('latency_ms'),
        firstTokenMs: integer('first_token_ms'),

        status: text('status').notNull(),
        error: text('error'),

        extra: jsonb('extra'),

        runId: text('run_id'),
        turnIndex: integer('turn_index'),
        stopReason: text('stop_reason'),
    },
    (t) => [
        index('idx_llm_traces_created_at').on(t.createdAt.desc()),
        index('idx_llm_traces_record_id').on(t.recordId),
        index('idx_llm_traces_call_type_created_at').on(t.callType, t.createdAt.desc()),
        index('idx_llm_traces_run_id_turn').on(t.runId, t.turnIndex),
    ],
)

export type LlmTrace = typeof llmTraces.$inferSelect
export type NewLlmTrace = typeof llmTraces.$inferInsert
