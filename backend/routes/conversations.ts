import { Router } from 'express'
import { createConversationController } from '../controllers/conversationController.js'
import type { ConversationControllerDeps } from '../controllers/conversationController.js'
import { agentRunRateLimiter, agentStreamRateLimiter, apiRateLimiter } from '../middleware/rateLimiters.js'
import authMiddleware from '../middleware/authMiddleware.js'

export function createConversationRouter(deps: ConversationControllerDeps = {}): Router {
    const c = createConversationController(deps)
    const router = Router()

    router.use(authMiddleware)
    router.get('/config', apiRateLimiter, c.getConfig)
    router.get('/', apiRateLimiter, c.listSessions)
    router.post('/messages', agentRunRateLimiter, c.sendMessage)
    // Must end in /stream: authMiddleware authenticates those from the refresh cookie.
    router.get('/runs/:runId/stream', agentStreamRateLimiter, c.streamRun)
    router.delete('/runs/:runId', apiRateLimiter, c.cancelRun)
    router.get('/:sessionId', apiRateLimiter, c.getSession)
    router.patch('/:sessionId', apiRateLimiter, c.renameSession)
    router.delete('/:sessionId', apiRateLimiter, c.deleteSession)

    return router
}

export default createConversationRouter()
