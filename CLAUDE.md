# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A goal-focused personal agent: it remembers the full history of each of the user's goals and proactively moves them forward. The codebase is being rebuilt from the old **Hindsight** app (notes + weekly reports). The design and step-by-step plan live in `dev-notes/GOAL_AGENT_REDESIGN_PLAN.md`; each step has its own plan file in `dev-notes/`. Check them before starting a step.

Step 0 (foundation and cleanup) is done: the old note, report, saved-memory and Python analytics code has been removed. Step 1 (goal domain data layer) is done: tables, repositories, services and status rules. Step 2 (conversation runtime) is done: a multi-turn goal chat agent with real goal tools, usable from `scripts/chat.ts`. Step 3 (frontend MVP) is done: conversation, goal and tracking routes, session titles, and the web app (home composer, streaming chat with history sidebar, Goals page with detail, Tracking page). Step 2's end-to-end acceptance was checked there.

## Commands

### Frontend (root directory)
```bash
npm run dev        # Vite dev server on port 3005 (proxies /api → localhost:3001)
npm run build      # tsc -b && vite build
npm run lint       # eslint
```

### Backend (`backend/` directory)
```bash
npm run dev          # tsx watch server.js (development with hot reload)
npm start            # cross-env NODE_ENV=production tsx server.js
npm run typecheck    # tsc (type-check only, no emit)
npm test             # vitest run
npm run db:generate  # drizzle-kit generate: write a migration from schema changes
npm run db:migrate   # drizzle-kit migrate: apply pending migrations
```

Backend runs on port 3001.

Scripts (from `backend/`, run with `npx tsx`):
- `scripts/chat.ts` — interactive goal chat as the demo user against the shared database. `--session <id>` continues a conversation, `--preload <goalId>`, `--fault <spec>`, `--model`, `--log`, `--no-trace`.
- `scripts/runAgentLoop.ts` — the evidence review demo over fixture inputs.
- `scripts/checkTraces.ts` — inspect `llm_traces` (`--run <runId>` replays one run).
- `scripts/checkDb.ts` — database connectivity check.

## Architecture

### Agent harness (`backend/agent/`)
- `loop.ts` — the agent loop. No orchestration framework: one while loop that tracks turns, tool calls, tokens, cost and latency. Exits when the model stops calling tools; turn/tool-call ceilings trigger one final call with tools withheld. Business-agnostic: everything run-specific comes from an `AgentSpec`.
- `spec.ts` — `AgentSpec`: name, trace `call_site`, prompt version and hash, tools and handlers, preamble (sent first on every call, never compacted), converge message, budget, and the first trace row's input. Specs are built per run.
- `specs/` — `evidenceReview.ts` (the `/agent` demo, fixture-backed stub tools, `call_site = 'agent_turn'`) and `goalChat.ts` (the goal chat agent, `call_site = 'goal_chat_turn'`). `prompts/` holds each spec's system prompt.
- `tools/` — evidence review stubs (`definitions.ts`, `stubs.ts`), goal tools (`goalTools.ts` definitions, `goalHandlers.ts` handlers) and shared types (`types.ts`).
  - Handlers get `ToolContext { signal, runId, userId?, sessionId? }`; goal tools pass `{ sessionId, runId }` to the services as the write source and return `internal` when there is no `userId`.
  - Goal handlers validate arguments with zod (`strict: false` on the definitions, so argument errors stay observable) and map errors: `NotFoundError` → `not_found`, `DomainValidationError` → `invalid_argument` with the domain code in `error.reason`, anything else → `internal` (details only in logs).
  - `ToolOutcome.goal` (`{ goalId, version?, rendered? }`) tells the system which goal a call touched; it never reaches the model. Only dossier reads (`get_goal_dossier`, `create_goal`) carry `version` and `rendered`.
- `context/` — goal chat context: `activeGoals.ts` (one line per active goal, up to 20), `workingSet.ts` (dossiers loaded in the conversation, up to 5, refreshed by version), `history.ts` (text replay of the conversation, 200k-token budget).
- `dossierRender.ts` — renders a `GoalDossier` as compact text for the model, with every id.
- `context.ts` — conversation size estimation and in-run compaction.
- `runRegistry.ts` — active-run limits (global and per user; `checkRunLimits` checks them up front), run deadline (90 s default, `deadlineMs` per run; goal chat uses 180 s), cancellation, SSE replay, abort on shutdown. In-process; used by the `/agent` demo and conversations.
- `faults.ts` — fault injection (tool error / timeout / stream interrupt), enabled only when `AGENT_FAULT_INJECTION=on`. Fault targets are checked against the spec's tool names; `faultPlanFromRequest` parses a request's specs.
- `runTrace.ts` — writes each run's trajectory to `llm_traces`, one row per model call. Tool calls are stored as summaries (no full results). `extra` carries `sessionId`, the run's `manifest` (first row only) and `fetched` (dossiers read that turn, with version).
- `sseEvents.ts` — SSE event shapes streamed to the frontend.
- Routes: `/api/agent/*` (`routes/agent.ts`, `controllers/agentController.ts`), evidence review demo only. Stream paths end in `/stream` and authenticate via the refresh cookie, since `EventSource` cannot send headers.

### Conversations
- Tables (`db/schema/conversations.ts`): `sessions` (title, `working_set` jsonb, `last_message_at`, run lock), `messages` (user and assistant; assistant rows keep each turn's narration and `stop_reason`), `message_tool_calls` (every tool call with arguments, full result, outcome, goal id and, for dossier reads, the goal version).
- `services/conversationService.ts` — `sendMessage(userId, sessionId | null, text, opts)` runs one message as one agent run: lock → load or create the session → read history, refresh the working set, load active goals → save the user message → run the goal chat spec → save the assistant message and its tool calls → update the working set and `last_message_at` → unlock.
  - It is split into `prepareMessage` (validate, lock, create the session) and `runPreparedMessage` (the run; unlocks in `finally`), so the HTTP route can answer before the run. `discardPreparedMessage` unlocks a prepared message that will not run and deletes its session if it was new.
  - A session is created by its first message (`sessionId = null`, optional `preloadGoalIds`); there are no empty sessions.
  - One run per session: `sessions.active_run_id` is taken with a conditional update and released in `finally`. A lock older than 10 minutes is treated as stale. A busy session throws `SessionBusyError`.
  - A run that throws still saves an assistant message with `stop_reason = 'error'`, then throws `ConversationRunError` carrying `sessionId` and `runId` (the original error is its `cause`), so a failed first message still yields the new session's id. Errors before the run (empty message, unknown session or preload goal, busy session) are thrown as they are. A cancelled run is not an error: it saves `aborted`, keeps any narration streamed before the cut, and returns normally.
  - Working set after a run: dossier reads add the fresh copy; a write to a goal already in the set marks it most recent (the next run's version check re-renders it); a write to a goal not in the set loads its dossier. Least recently used entries are evicted past 5.
- Goal chat preamble order, stable parts first for prompt caching: system prompt → history → active goals (with the current time) → working set → the new message.
- Titles: `services/sessionTitleService.ts` `generateTitle` makes one from the first message (and the reply, when the message is under 10 characters), with `call_site = 'session_title'`. It never throws; it falls back to the cut first message. The controller runs it alongside the reply and sends a `session_title` SSE event; `scripts/chat.ts` sessions get no title.
- Routes: `/api/conversations/*` (`routes/conversations.ts`, `controllers/conversationController.ts`, built with injected deps for tests). `POST /messages` checks run limits, prepares the message and answers 202 with `{ sessionId, runId }`; the run continues in `runRegistry` and the client follows `GET /runs/:runId/stream`. `DELETE /runs/:runId` cancels. Also `GET /` (list, `?q=` searches titles), `GET /:sessionId`, `GET /config`. Errors: 400 invalid, 404 unknown, 409 busy session, 429 run limit.

### Goal and tracking routes
- `/api/goals` (`routes/goals.ts`, `controllers/goalController.ts`): list of goal cards (`?lifecycle=`), goal detail, activity (opaque cursor), and `PATCH /:goalId/todos/:todoId` to check a todo off or reopen it. Panel writes carry no source and show as "from panel".
- `/api/tracking/week` (`routes/tracking.ts`, `controllers/trackingController.ts`): `trackingService.getWeekOverview`, the current UTC week (Monday to Sunday): dated todos due this week or overdue, undated todos, milestones due within 14 days, and each active goal's status and progress count.
- Shared controller helpers: `controllers/httpHelpers.ts` (`requireUserId`, `paramOf`, `sendServiceError`).

### Goal domain
- Tables (`db/schema/goals.ts`, `tracking.ts`, `memoryChanges.ts`): `goals`, `milestones`, `todos`, `progress_events`, `blockers`, `memory_changes`.
- `services/goalService.ts` — goals (create, update, complete, archive, reopen), milestones and todos. `createGoal` can take initial milestones and todos (a todo points at a milestone by index) and creates them all in one transaction at version 1. `services/trackingService.ts` — progress, todo check-off, blockers, activity, status. `services/dossierService.ts` — the goal dossier, one consistent snapshot of a goal's full current state (`getDossier`), and its version.
- Every write goes through `mutateGoal` (`services/goalMutation.ts`): one transaction that locks the goal row, applies the change, bumps `goals.version` and writes `memory_changes`. Completions (todo, milestone) and progress write a progress event instead of a memory change, so activity shows them once.
- Activity is not a table: it merges `progress_events` with applied `memory_changes` (`repositories/activityRepository.ts`).
- Status (`achieved` / `archived` / `off_track` / `stalled` / `in_progress`) is computed on read by the pure function `domain/goalStatus.ts`; it is never stored.
- Services throw `NotFoundError` (also for other users' goals) and `DomainValidationError` (with a `code`) from `services/errors.ts`.
- Child-table repositories filter by `goalId` only; services must check ownership through the goal first. The exception is queries with `ByUser` in the name (e.g. `todoRepository.listForWeekByUser`), which span goals and filter by the owner themselves. Likewise `messageRepository` filters by `sessionId` only; check the session's owner first.

### Auth
- Access token (JWT, 15 min) in the `Authorization` header; refresh token (JWT, 7 days) in an httpOnly cookie. Only a SHA-256 hash of the refresh token is stored; `/auth/refresh` rotates it.
- Users live in the Postgres `users` table, accessed through `backend/repositories/userRepository.ts`. Emails are trimmed and lowercased on write and lookup.
- Demo login (`/auth/demo-login`) signs in with `DEMO_USER_EMAIL` / `DEMO_USER_PASSWORD`; that account must exist in `users`.

### Data layout
- All Postgres access goes through Drizzle (see below). `llm_traces` is written by `lib/trace.ts` through the legacy table definition in `db/legacy/llmTraces.ts`.
- The server no longer connects to MongoDB. Legacy Mongo data and legacy Postgres tables are kept until step 9.

### MCP (disabled)
- `/api/mcp` and `/.well-known/*` are not mounted. The OAuth code (`controllers/oauth*.ts`, `controllers/mcpConnectionsController.ts`, `routes/mcp.js`, `routes/oauthDiscovery.ts`, `lib/mcp*.ts`, `middleware/mcpAuth.ts`), the `OAuthClient` / `McpRefreshToken` mongoose models and the `mongoose` dependency are kept until the MCP decision.
- Before re-enabling MCP: `McpRefreshToken.userId` is still an ObjectId, but user ids are now UUID strings.

## Database (Drizzle)

New Postgres access goes through Drizzle (`backend/db/client.ts`, exported as `pg`; connects via `DATABASE_URL`). Schema lives in `backend/db/schema/`, migrations in `backend/db/migrations/`.

- Only use `npm run db:generate` + `npm run db:migrate`. **Never run `drizzle-kit push` or `drizzle-kit pull`**: the database is shared with production and still holds legacy tables, and `push` diffs the whole database and may propose dropping tables it doesn't know.
- New table names must not reuse a legacy table name: `note_embeddings`, `cognitive_units`, `period_reports`, `saved_memories`, `llm_traces`.
- Existing legacy tables that new code reads or writes are described in `backend/db/legacy/` (currently `llm_traces`). That folder is outside `db/schema/`, so drizzle-kit never generates migrations for it. In PGlite tests, `createLlmTraces()` builds the table from `SQL/llm_traces.sql`.
- Data access lives in `backend/repositories/`; routes and services don't write SQL directly.
- Repository functions take an optional last argument `db: Db = pg` (`db/types.ts`). Pass the transaction `tx` inside transactions, and the test database in tests.
- Tests that need a database use PGlite, an in-memory Postgres (`test/helpers/testDb.ts`: `createTestDb()`, `truncateAll()`, `insertTestUser()`), and live in `test/db/`. They still `vi.mock('../../db/client.js')` so they can never reach the shared database.
- Check connectivity with `npx tsx scripts/checkDb.ts` (from `backend/`).

## Business Clock

- Business time (idle days, due dates, feed generation) comes from `now()` in `backend/lib/clock.ts`. Do not call `new Date()` / `Date.now()` directly for it.
- Exception: measuring elapsed time (latency, timeouts, deadlines) keeps using real time. Existing timing in the agent loop and runRegistry stays as is.
- Tests override it with `setClockForTests(fn)` and restore with `resetClock()`.
- Audit columns (`created_at` / `updated_at`) use real time, with one exception: `goals.created_at` is business time, set from `now()` by `createGoal`. Status rules count idle days from it.
- Calendar dates (`due_date`) are `'YYYY-MM-DD'` strings, and "today" is computed in UTC (`domain/dates.ts`) until users have a time zone.

## Conventions

- New BullMQ queue names start with `goal-` (e.g. `goal-consolidation`, `goal-feed`) so they never collide with the old production queues `ai-processing` / `report-generation`.

## Frontend Structure

- **State**: Redux for auth (`authSlice`); TanStack Query client in `src/library/queryClient.ts`
- **Styling**: SCSS modules per component; design tokens in `src/styles/_token.scss`
- **Routes**: `/` (LandingPage), `/login`, `/register`; inside `components/AppShell` (sidebar with conversation history, a drawer below 768px): `/home` (composer; `?goal=<id>` preloads a goal), `/c/:sessionId` (chat), `/goals` (`?show=`), `/goals/:goalId` (`?tab=activity`), `/tracking`; `/agent` (`pages/AgentDemo`) stays outside the shell — all protected except landing/auth
- **Auth flow**: On mount, `AppContent` attempts token refresh via `/auth/refresh`. `ProtectedRoute` handles redirect; landing/login/register stay accessible without auth. `api/axios.ts` retries a 401 once after refreshing.
- **API layer**: `src/api/conversations.ts`, `goals.ts`, `tracking.ts` (each exports its query keys); response types in `src/types/api.ts`, SSE types in `src/types/stream.ts`.
- **Chat**: `useConversationStream` follows a run over `EventSource` and refreshes queries when it ends; the stream is closed on error, never reconnected (a reconnect would replay the whole run). Components in `components/Chat/` (message list, tool call chips, composer, dev fault panel).
- **Goals and tracking**: components in `components/Goals/`; `useTodoToggle` checks todos off with an optimistic update of the detail and week caches.
- **Agent stream**: `useAgentStream` opens an `EventSource` to `/agent/runs/:runId/stream`.
- **API errors**: use `getApiErrorMessage()` from `src/utils/apiErrorMessage.ts`.
- **Dates**: display helpers in `src/utils/dates.ts`; times show in the browser's time zone.

## Environment

Backend (`backend/.env`):
- `DATABASE_URL` — Supabase session pooler connection string
- `OPENAI_API_KEY` — read implicitly by the OpenAI SDK
- `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`
- `REDIS_URL` (or `REDIS_HOST` / `REDIS_PORT`)
- `CLIENT_ORIGIN`, `COOKIE_SECURE`, `COOKIE_SAMESITE`
- `DEMO_USER_EMAIL`, `DEMO_USER_PASSWORD`
- `AGENT_FAULT_INJECTION` (optional, `on` to enable), `PORT` (optional)
- MCP only: `MCP_BASE_URL`, `MCP_TOKEN_SECRET` (falls back to `JWT_SECRET`)

Frontend (root `.env.development` / `.env.production`): `VITE_API_BASE_URL` (set to backend URL in production; dev uses Vite proxy so can be omitted).

## Deployment

- Frontend: Vercel (`vercel.json` at root)
- Backend: Fly.io (`backend/fly.toml`, `backend/Dockerfile`)

## Workflow Rules (follow these for every code change)

Before writing or modifying any code, always follow this process:

1. **Confirm requirements first.** Before touching any code, restate your understanding of what I want and confirm it with me. Do not start writing code until I have confirmed.

2. **Search the codebase freely, then report what you found.** Locate the relevant files yourself. Before making changes, tell me which files you plan to modify and why, so I can confirm the targets are right.

3. **Pause and ask when unclear.** While working, if anything is ambiguous, or if you encounter a conflict, an unexpected situation, or a decision point I haven't specified, stop and ask me for clarification rather than guessing or proceeding on assumptions.

4. **Proceed only after alignment.** Only begin writing code once requirements are confirmed and the target files are agreed upon.

5. **Write all code comments in English.** All comments in the code must be written in English, regardless of the language we are communicating in during our conversation. Commit messages should also be in English.

6. **New files are TypeScript; existing `.js` files stay `.js`.** Every new backend or frontend file must be written in TypeScript (`.ts` / `.tsx`). Do not rewrite or rename existing `.js` files to TypeScript — keep editing them in place as JavaScript. A new `.ts` file may freely import an existing `.js` module (imports use the `.js` extension under `NodeNext` resolution). Backend TypeScript runs directly via `tsx` and is type-checked with `npm run typecheck` (`strict: true`, `noEmit`) — run it before handing work back.
