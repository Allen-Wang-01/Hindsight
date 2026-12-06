// Embedded history for retrieval. Rows carry user_id, so searches filter by the owner directly.
import { randomUUID } from 'node:crypto'
import { and, cosineDistance, desc, eq, gte, inArray, not, or, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import {
    evidenceEmbeddings,
    messageToolCalls,
    type EvidenceEmbedding,
    type EvidenceKind,
    type NewEvidenceEmbedding,
} from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export type EvidenceInput = Omit<NewEvidenceEmbedding, 'id' | 'createdAt' | 'updatedAt'>

/** Inserts the row, or overwrites the one for the same source. */
export async function upsert(values: EvidenceInput, db: Db = pg): Promise<void> {
    await db
        .insert(evidenceEmbeddings)
        .values({ ...values, id: randomUUID() })
        .onConflictDoUpdate({
            target: [evidenceEmbeddings.kind, evidenceEmbeddings.sourceId],
            set: {
                content: values.content,
                embedding: values.embedding,
                goalId: values.goalId ?? null,
                sessionId: values.sessionId ?? null,
                occurredAt: values.occurredAt,
                updatedAt: new Date(),
            },
        })
}

export async function deleteBySource(kind: EvidenceKind, sourceId: string, db: Db = pg): Promise<void> {
    await db
        .delete(evidenceEmbeddings)
        .where(and(eq(evidenceEmbeddings.kind, kind), eq(evidenceEmbeddings.sourceId, sourceId)))
}

export type EvidenceHit = Omit<EvidenceEmbedding, 'embedding'> & { similarity: number }

export interface EvidenceSearchOptions {
    limit: number
    /** Only this goal's rows, plus summaries of conversations that had a tool call on it. */
    goalId?: string
    /** Rows below this similarity are left out. */
    minSimilarity?: number
    /** Leaves out this conversation's own summary. */
    excludeSessionId?: string
}

/** The user's rows closest to the query vector by cosine similarity, best first. */
export async function search(
    userId: string,
    query: number[],
    opts: EvidenceSearchOptions,
    db: Db = pg,
): Promise<EvidenceHit[]> {
    const similarity = sql<number>`1 - (${cosineDistance(evidenceEmbeddings.embedding, query)})`
    const isSummary = eq(evidenceEmbeddings.kind, 'session_summary')
    const conditions = [eq(evidenceEmbeddings.userId, userId)]
    if (opts.goalId) {
        const sessionsOnGoal = db
            .selectDistinct({ sessionId: messageToolCalls.sessionId })
            .from(messageToolCalls)
            .where(eq(messageToolCalls.goalId, opts.goalId))
        conditions.push(
            or(
                eq(evidenceEmbeddings.goalId, opts.goalId),
                and(isSummary, inArray(evidenceEmbeddings.sessionId, sessionsOnGoal)),
            )!,
        )
    }
    if (opts.minSimilarity !== undefined) conditions.push(gte(similarity, opts.minSimilarity))
    if (opts.excludeSessionId) {
        conditions.push(not(and(isSummary, eq(evidenceEmbeddings.sourceId, opts.excludeSessionId))!))
    }
    const rows = await db
        .select({
            id: evidenceEmbeddings.id,
            userId: evidenceEmbeddings.userId,
            kind: evidenceEmbeddings.kind,
            sourceId: evidenceEmbeddings.sourceId,
            goalId: evidenceEmbeddings.goalId,
            sessionId: evidenceEmbeddings.sessionId,
            content: evidenceEmbeddings.content,
            occurredAt: evidenceEmbeddings.occurredAt,
            createdAt: evidenceEmbeddings.createdAt,
            updatedAt: evidenceEmbeddings.updatedAt,
            similarity,
        })
        .from(evidenceEmbeddings)
        .where(and(...conditions))
        .orderBy(desc(similarity))
        .limit(opts.limit)
    return rows.map((r) => ({ ...r, similarity: Number(r.similarity) }))
}
