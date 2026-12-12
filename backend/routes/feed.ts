import { Router } from 'express'
import { createFeedController } from '../controllers/feedController.js'
import type { FeedControllerDeps } from '../controllers/feedController.js'
import { apiRateLimiter } from '../middleware/rateLimiters.js'
import authMiddleware from '../middleware/authMiddleware.js'

export function createFeedRouter(deps: FeedControllerDeps = {}): Router {
    const c = createFeedController(deps)
    const router = Router()

    router.use(authMiddleware)
    router.use(apiRateLimiter)
    router.get('/', c.list)
    router.post('/:suggestionId/dismiss', c.dismiss)
    router.post('/:suggestionId/execute', c.execute)

    return router
}

export default createFeedRouter()
