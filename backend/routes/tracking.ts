import { Router } from 'express'
import { createTrackingController } from '../controllers/trackingController.js'
import type { TrackingControllerDeps } from '../controllers/trackingController.js'
import { apiRateLimiter } from '../middleware/rateLimiters.js'
import authMiddleware from '../middleware/authMiddleware.js'

export function createTrackingRouter(deps: TrackingControllerDeps = {}): Router {
    const c = createTrackingController(deps)
    const router = Router()

    router.use(authMiddleware)
    router.use(apiRateLimiter)
    router.get('/week', c.getWeek)

    return router
}

export default createTrackingRouter()
