import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import authRoutes from './routes/auth.js'
import cookieParser from 'cookie-parser';
import { authRateLimiter } from './middleware/rateLimiters.js'
import { env } from './config/env.js'
import { checkDbConnection } from './db/client.js'
import agentRouter from './routes/agent.js'
import conversationRouter from './routes/conversations.js'
import goalRouter from './routes/goals.js'
import trackingRouter from './routes/tracking.js'
import proposalRouter from './routes/proposals.js'
import userMemoryRouter from './routes/userMemory.js'
import feedRouter from './routes/feed.js'
import { installShutdownHandlers, registerShutdownStep } from './lib/shutdown.js'
import { memoryUpkeepEnabled, startMemoryUpkeep } from './services/memoryUpkeep.js'
dotenv.config();

const app = express();

/**
 * Trust the first proxy (required when running behind Fly.io, Vercel, Nginx, etc.)
 * This must be set BEFORE any middleware that relies on client IP,
 * such as rate limiting or authentication.
 */
app.set("trust proxy", 1);

app.use(cookieParser());
app.use(cors({
    origin: env.clientOrigin,
    credentials: true,
}))
app.use(express.json({ limit: '1mb' }));

// MCP (/api/mcp, /.well-known/*) is not mounted until the MCP decision is made.
app.use('/api/auth', authRateLimiter, authRoutes);
app.use('/api/agent', agentRouter)
app.use('/api/conversations', conversationRouter)
app.use('/api/goals', goalRouter)
app.use('/api/tracking', trackingRouter)
app.use('/api/proposals', proposalRouter)
app.use('/api/user-memory', userMemoryRouter)
app.use('/api/feed', feedRouter)

app.use((err, req, res, next) => {
    res.status(500).json({ message: "Internal Server Error" });
})

app.get('/', (req, res) => {
    res.send('Auth Backend is running')
})

const PORT = process.env.PORT || 3001;
const server = app.listen(PORT, async () => {
    console.log(`Server running on port ${PORT}`);
    await checkDbConnection()
});

installShutdownHandlers(server);

if (memoryUpkeepEnabled()) {
    registerShutdownStep(startMemoryUpkeep())
}
