import { Router } from 'express'
import { createGoalController } from '../controllers/goalController.js'
import type { GoalControllerDeps } from '../controllers/goalController.js'
import { apiRateLimiter } from '../middleware/rateLimiters.js'
import authMiddleware from '../middleware/authMiddleware.js'

export function createGoalRouter(deps: GoalControllerDeps = {}): Router {
    const c = createGoalController(deps)
    const router = Router()

    router.use(authMiddleware)
    router.use(apiRateLimiter)
    router.get('/', c.listGoals)
    router.get('/:goalId', c.getGoal)
    router.get('/:goalId/activity', c.getActivity)
    router.get('/:goalId/memory', c.getMemory)
    router.get('/:goalId/memory/changes', c.getMemoryChanges)
    router.patch('/:goalId/todos/:todoId', c.setTodoStatus)

    return router
}

export default createGoalRouter()
