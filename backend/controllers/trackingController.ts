// HTTP entry points for the Tracking page.
import type { Request, Response } from 'express'
import type { Db } from '../db/types.js'
import { getWeekOverview } from '../services/trackingService.js'
import { requireUserId } from './httpHelpers.js'

export interface TrackingControllerDeps {
    db?: Db
}

export function createTrackingController(deps: TrackingControllerDeps = {}) {
    return {
        /** GET /api/tracking/week */
        async getWeek(req: Request, res: Response): Promise<void> {
            const userId = requireUserId(req, res)
            if (!userId) return
            res.json(await getWeekOverview(userId, deps.db))
        },
    }
}
