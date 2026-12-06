import { Router } from 'express'
import { createProposalController } from '../controllers/proposalController.js'
import type { ProposalControllerDeps } from '../controllers/proposalController.js'
import { apiRateLimiter } from '../middleware/rateLimiters.js'
import authMiddleware from '../middleware/authMiddleware.js'

export function createProposalRouter(deps: ProposalControllerDeps = {}): Router {
    const c = createProposalController(deps)
    const router = Router()

    router.use(authMiddleware)
    router.use(apiRateLimiter)
    router.post('/:proposalId/confirm', c.confirm)
    router.post('/:proposalId/reject', c.reject)

    return router
}

export default createProposalRouter()
