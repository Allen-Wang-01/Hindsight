// HTTP entry points for the Goals page and goal detail. Writes here come from the panel, so they carry no source.
import type { Request, Response } from 'express'
import { GOAL_LIFECYCLES, type GoalLifecycle } from '../db/schema/index.js'
import type { Db } from '../db/types.js'
import type { ActivityCursor } from '../repositories/activityRepository.js'
import { getGoalDetail, listGoalCards } from '../services/dossierService.js'
import { getGoalMemory, listMemoryChanges } from '../services/memoryService.js'
import { completeTodo, getActivity, reopenTodo } from '../services/trackingService.js'
import { paramOf, requireUserId, sendServiceError } from './httpHelpers.js'
import { proposalView } from './proposalView.js'
import { memoryJobs } from '../services/memoryUpkeep.js'

export interface GoalControllerDeps {
    db?: Db
}

type Handler = (req: Request, res: Response) => Promise<void>

export interface GoalController {
    listGoals: Handler
    getGoal: Handler
    getActivity: Handler
    getMemory: Handler
    getMemoryChanges: Handler
    setTodoStatus: Handler
}

/** Activity cursors travel as opaque base64url JSON. */
export function encodeCursor(cursor: ActivityCursor): string {
    return Buffer.from(JSON.stringify({ t: cursor.occurredAt.toISOString(), id: cursor.id })).toString('base64url')
}

export function decodeCursor(raw: string): ActivityCursor | null {
    try {
        const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { t?: unknown; id?: unknown }
        if (typeof parsed.t !== 'string' || typeof parsed.id !== 'string') return null
        const occurredAt = new Date(parsed.t)
        return Number.isNaN(occurredAt.getTime()) ? null : { occurredAt, id: parsed.id }
    } catch {
        return null
    }
}

export function createGoalController(deps: GoalControllerDeps = {}): GoalController {
    const { db } = deps

    return {
        /** GET /api/goals?lifecycle=active|completed|archived */
        async listGoals(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const raw = req.query['lifecycle'] ?? 'active'
            if (typeof raw !== 'string' || !GOAL_LIFECYCLES.includes(raw as GoalLifecycle)) {
                res.status(400).json({ error: `lifecycle must be one of: ${GOAL_LIFECYCLES.join(', ')}` })
                return
            }
            const goals = await listGoalCards(userId, { lifecycle: raw as GoalLifecycle }, db)
            res.json({ goals })
        },

        /** GET /api/goals/:goalId */
        async getGoal(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            try {
                res.json(await getGoalDetail(userId, paramOf(req, 'goalId') ?? '', db))
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** GET /api/goals/:goalId/activity?cursor=&limit= */
        async getActivity(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return

            const rawCursor = req.query['cursor']
            let cursor: ActivityCursor | undefined
            if (typeof rawCursor === 'string' && rawCursor.length > 0) {
                const decoded = decodeCursor(rawCursor)
                if (!decoded) {
                    res.status(400).json({ error: 'Invalid cursor' })
                    return
                }
                cursor = decoded
            }
            const rawLimit = req.query['limit']
            const limit = typeof rawLimit === 'string' ? Number.parseInt(rawLimit, 10) : NaN

            try {
                const page = await getActivity(
                    userId,
                    paramOf(req, 'goalId') ?? '',
                    { ...(Number.isFinite(limit) ? { limit } : {}), ...(cursor ? { cursor } : {}) },
                    db,
                )
                res.json({
                    items: page.items,
                    nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
                })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** GET /api/goals/:goalId/memory: the dossier text the agent reads, and every proposal. */
        async getMemory(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            try {
                const memory = await getGoalMemory(userId, paramOf(req, 'goalId') ?? '', db)
                res.json({
                    version: memory.version,
                    rendered: memory.rendered,
                    proposals: memory.proposals.map((p) => proposalView(p)),
                    sessionTitles: Object.fromEntries(memory.sessionTitles),
                })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** GET /api/goals/:goalId/memory/changes?cursor=&limit= */
        async getMemoryChanges(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const rawCursor = req.query['cursor']
            let cursor: ActivityCursor | undefined
            if (typeof rawCursor === 'string' && rawCursor.length > 0) {
                const decoded = decodeCursor(rawCursor)
                if (!decoded) {
                    res.status(400).json({ error: 'Invalid cursor' })
                    return
                }
                cursor = decoded
            }
            const rawLimit = req.query['limit']
            const limit = typeof rawLimit === 'string' ? Number.parseInt(rawLimit, 10) : NaN
            try {
                const page = await listMemoryChanges(
                    userId,
                    paramOf(req, 'goalId') ?? '',
                    { ...(Number.isFinite(limit) ? { limit } : {}), ...(cursor ? { cursor } : {}) },
                    db,
                )
                res.json({
                    items: page.items,
                    nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
                    sessionTitles: Object.fromEntries(page.sessionTitles),
                })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },

        /** PATCH /api/goals/:goalId/todos/:todoId  Body: { status: 'done' | 'open' } */
        async setTodoStatus(req, res) {
            const userId = requireUserId(req, res)
            if (!userId) return
            const status = (req.body as { status?: unknown } | undefined)?.status
            if (status !== 'done' && status !== 'open') {
                res.status(400).json({ error: "status must be 'done' or 'open'" })
                return
            }
            const goalId = paramOf(req, 'goalId') ?? ''
            const todoId = paramOf(req, 'todoId') ?? ''
            try {
                const todo =
                    status === 'done'
                        ? await completeTodo(userId, goalId, todoId, { db })
                        : await reopenTodo(userId, goalId, todoId, { db })
                memoryJobs.goalsChanged(userId, [goalId])
                res.json({ todo })
            } catch (err) {
                if (!sendServiceError(res, err)) throw err
            }
        },
    }
}
