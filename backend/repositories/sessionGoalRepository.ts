// Links between conversations and the goals they were about.
import { and, desc, eq, ne, sql } from 'drizzle-orm'
import { pg } from '../db/client.js'
import { goals, sessionGoals, sessions, type Session, type SessionGoalSource } from '../db/schema/index.js'
import type { Db } from '../db/types.js'

export interface NewLink {
    goalId: string
    source: SessionGoalSource
    at: Date
}

/** Adds links, or moves last_linked_at forward on existing ones; the first source is kept. */
export async function link(sessionId: string, links: NewLink[], db: Db = pg): Promise<void> {
    // One row per goal, so the upsert never touches the same row twice.
    const byGoal = new Map<string, { source: SessionGoalSource; first: Date; last: Date }>()
    for (const l of links) {
        const seen = byGoal.get(l.goalId)
        if (!seen) byGoal.set(l.goalId, { source: l.source, first: l.at, last: l.at })
        else {
            if (l.at < seen.first) seen.first = l.at
            if (l.at > seen.last) seen.last = l.at
        }
    }
    if (byGoal.size === 0) return
    const rows = sql.join(
        [...byGoal].map(
            ([goalId, v]) =>
                sql`(${goalId}, ${v.source}, ${v.first.toISOString()}::timestamptz, ${v.last.toISOString()}::timestamptz)`,
        ),
        sql`, `,
    )
    // Joined with goals so a goal that no longer exists is skipped instead of failing the caller's transaction.
    await db.execute(sql`
        insert into ${sessionGoals} (session_id, goal_id, source, first_linked_at, last_linked_at)
        select ${sessionId}, v.goal_id, v.source, v.first_at, v.last_at
        from (values ${rows}) as v(goal_id, source, first_at, last_at)
        join ${goals} g on g.id = v.goal_id
        on conflict (session_id, goal_id)
        do update set last_linked_at = greatest(${sessionGoals}.last_linked_at, excluded.last_linked_at)
    `)
}

/** The user's conversations linked to a goal, most recent message first. */
export async function listSessionsForGoal(
    userId: string,
    goalId: string,
    opts: { limit: number; excludeSessionId?: string },
    db: Db = pg,
): Promise<Session[]> {
    const rows = await db
        .select({ session: sessions })
        .from(sessionGoals)
        .innerJoin(sessions, eq(sessions.id, sessionGoals.sessionId))
        .where(
            and(
                eq(sessionGoals.goalId, goalId),
                eq(sessions.userId, userId),
                opts.excludeSessionId ? ne(sessions.id, opts.excludeSessionId) : undefined,
            ),
        )
        .orderBy(sql`${sessions.lastMessageAt} desc nulls last`, desc(sessions.createdAt))
        .limit(opts.limit)
    return rows.map((r) => r.session)
}
