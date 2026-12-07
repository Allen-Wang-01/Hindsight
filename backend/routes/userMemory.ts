import { Router } from 'express'
import { createUserMemoryController } from '../controllers/userMemoryController.js'
import type { UserMemoryControllerDeps } from '../controllers/userMemoryController.js'
import { apiRateLimiter } from '../middleware/rateLimiters.js'
import authMiddleware from '../middleware/authMiddleware.js'

export function createUserMemoryRouter(deps: UserMemoryControllerDeps = {}): Router {
    const c = createUserMemoryController(deps)
    const router = Router()

    router.use(authMiddleware)
    router.use(apiRateLimiter)
    router.get('/', c.list)
    router.post('/', c.create)
    router.get('/changes', c.listChanges)
    router.patch('/:memoryId', c.update)
    router.post('/:memoryId/restore', c.restore)
    router.delete('/:memoryId', c.remove)

    return router
}

export default createUserMemoryRouter()
