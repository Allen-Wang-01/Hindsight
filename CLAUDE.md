# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A goal-focused personal agent: it remembers the full history of each of the user's goals and proactively moves them forward. The codebase is being rebuilt from the old **Hindsight** app (notes + weekly reports). The design and step-by-step plan live in `dev-notes/GOAL_AGENT_REDESIGN_PLAN.md`; each step has its own plan file in `dev-notes/`. Check them before starting a step.

Step 0 (foundation and cleanup) is done: the old note, report, saved-memory and Python analytics code has been removed. Step 1 (goal domain data layer) is done: tables, repositories, services and status rules. Step 2 (conversation runtime) is done: a multi-turn goal chat agent with real goal tools, usable from `scripts/chat.ts`. Step 3 (frontend MVP) is done: conversation, goal and tracking routes, session titles, and the web app (home composer, streaming chat with history sidebar, Goals page with detail, Tracking page). Step 2's end-to-end acceptance was checked there. Step 4 (memory rules, consolidation and retrieval) is done: confirmation proposals, the goal Memory tab, expandable tool cards, background upkeep, conversation summaries, `search_history` (see `dev-notes/STEP4_MEMORY_PLAN.md`). User memory (the plan's 6c, moved forward) is done: the agent remembers facts, preferences and current context about the user across goals, shown and editable on the Memory page (see `dev-notes/STEP_USER_MEMORY_PLAN.md`). Conversation management is done: rename, permanent delete, full titles on hover (see `dev-notes/STEP_CONVERSATION_MANAGEMENT_PLAN.md`). Step 5 (skill layer and goal notes) is done: on-demand skills, a Markdown notes doc per goal with exact-replace editing, progress continued within a conversation, conversation–goal links and `list_goal_conversations`, the goal Notes tab (see `dev-notes/STEP5_SKILL_PLAN.md`). Step 6 (feed and reflection) is done: rule cards on the home feed, chat from a card and one-click "Do it", progress inferred after a conversation, daily reflection (see `dev-notes/STEP6_FEED_PLAN.md`). Next, to be decided: the duplicated displays across the goal Memory tab, Activity and tool cards (section 9 of the user memory plan, deferred), or step 7.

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
- `scripts/consolidate.ts` — runs memory upkeep now: `--goal <id>` / `--session <id>` (repeatable; a session also gets its inferred goal links and progress cards) or `--all` as the demo user, `--reflect` (reflect now, ignoring once a day), or `--sweep` (one sweep as the server runs it, all users).
- `scripts/shiftGoalTime.ts --goal <id> --days <n> [--yes]` — moves a demo goal's business times back n days (preview without `--yes`), to test stalled and overdue cards. It cannot be undone.
- `scripts/checkFeed.ts [--days n]` — feed cards of the demo user by source and kind: raised, taken up, dismissed by reason.

## Architecture

### Agent harness (`backend/agent/`)
- `loop.ts` — the agent loop. No orchestration framework: one while loop that tracks turns, tool calls, tokens, cost and latency. Exits when the model stops calling tools; turn/tool-call ceilings trigger one final call with tools withheld. Business-agnostic: everything run-specific comes from an `AgentSpec`.
- `spec.ts` — `AgentSpec`: name, trace `call_site`, prompt version and hash, tools and handlers, preamble (sent first on every call, never compacted), converge message, budget, and the first trace row's input. Specs are built per run.
- `specs/` — `evidenceReview.ts` (the `/agent` demo, fixture-backed stub tools, `call_site = 'agent_turn'`) and `goalChat.ts` (the goal chat agent, `call_site = 'goal_chat_turn'`). `prompts/` holds each spec's system prompt.
- `skills/` — Markdown skills with frontmatter (`name`, `description`, `goal_type`); a skill's version is the first 12 hex characters of its file's sha256. `core.md` is always loaded (memory writing, goal notes, looking back, asking questions, style); `learning.md` and `project.md` load on demand. `loader.ts` reads them at startup (restart after editing one). Skills give defaults: the user's own way of working, kept in the goal's notes (`How I study` / `How I work`), comes first.
- `tools/` — evidence review stubs (`definitions.ts`, `stubs.ts`), goal tools (`goalTools.ts` definitions, `goalHandlers.ts` handlers), user memory tools (`userMemoryTools.ts`), notes tools (`notesTools.ts`: `read_notes` with line numbers, `edit_notes` exact unique replacements, `write_notes` to start or restructure), `skillTools.ts` (`load_skill`), `goalConversations.ts` (`list_goal_conversations`: the latest conversations linked to a goal, with summaries) and shared types (`types.ts`). `GOAL_TOOLS` and `createGoalHandlers` include all of them.
  - Loaded skills persist per conversation (`sessions.loaded_skills`). A dossier read of a goal whose type has an unloaded skill returns a `skill_not_loaded` hint in the result (not in the rendered dossier, which the working set caches).
  - `validatedTool.ts` wraps every goal chat handler: user check, zod validation, error mapping.
  - Handlers get `ToolContext { signal, runId, userId?, sessionId? }`; goal tools pass `{ sessionId, runId }` to the services as the write source and return `internal` when there is no `userId`.
  - Goal handlers validate arguments with zod (`strict: false` on the definitions, so argument errors stay observable) and map errors: `NotFoundError` → `not_found`, `DomainValidationError` → `invalid_argument` with the domain code in `error.reason`, anything else → `internal` (details only in logs).
  - `ToolOutcome.goal` (`{ goalId, version?, rendered?, proposalId? }`) tells the system which goal a call touched; it never reaches the model. `ToolOutcome.userMemory` (`{ memoryId }`) is trace-only. Only dossier reads (`get_goal_dossier`, `create_goal`) carry `version` and `rendered`; `proposalId` is set when the call made or extended a proposal.
  - `historySearch.ts` — `search_history(query, goal_id?)`: embeds the query, searches `evidence_embeddings` (top 8, similarity floor 0.3, `strong` from 0.5; starting values to tune on traces), leaves out the current conversation's own summary. With `goal_id`: that goal's rows plus summaries of conversations linked to it in `session_goals`. Scores go to the trace (`ToolOutcome.hits`), the model sees `relatedness`.
- `context/` — goal chat context: `feedOrigin.ts` (the feed card a conversation was opened from, every run of it), `skills.ts` (the catalog of loadable skills, then the full text of core and of skills loaded in this conversation; history replays `load_skill` results without the text), `userMemory.ts` ("About the user": every valid user memory, one line each with id and kind), `activeGoals.ts` (one line per active goal, up to 20), `proposals.ts` (pending proposals, and how this conversation's earlier ones were resolved), `workingSet.ts` (dossiers loaded in the conversation, up to 5, refreshed by version), `history.ts` (text replay of the conversation, 200k-token budget).
- `dossierRender.ts` — renders a `GoalDossier` as compact text for the model, with every id. Lists are capped (open todos 25, open blockers 10, completed milestones latest 5, with "...and N more"). The goal's notes come with their version, then the timeline (latest first) and earlier progress as the rolling summary.
- `proposalRender.ts` — readable text for proposal operations. `toolDisplay.ts` — `describeToolCall`: the readable summary of a goal tool call (label, target, fields, error, search hits) used by the chat view and SSE; the user never sees raw JSON. `toolEffects.ts` — `isMemoryWrite`: whether a call changed a goal or a user memory now (reads, searches, pending proposals and no-ops do not count).
- `context.ts` — conversation size estimation and in-run compaction.
- `runRegistry.ts` — active-run limits (global and per user; `checkRunLimits` checks them up front), run deadline (90 s default, `deadlineMs` per run; goal chat uses 180 s), cancellation, SSE replay, abort on shutdown. In-process; used by the `/agent` demo and conversations.
- `faults.ts` — fault injection (tool error / timeout / stream interrupt), enabled only when `AGENT_FAULT_INJECTION=on`. Fault targets are checked against the spec's tool names; `faultPlanFromRequest` parses a request's specs.
- `runTrace.ts` — writes each run's trajectory to `llm_traces`, one row per model call. Tool calls are stored as summaries (no full results). `extra` carries `sessionId`, the run's `manifest` (first row only) and `fetched` (dossiers read that turn, with version).
- `sseEvents.ts` — SSE event shapes streamed to the frontend. `createSseHooks` takes an optional describer, so goal chat streams `tool_start.label` and `tool_end.display` while the `/agent` demo is unchanged.
- Routes: `/api/agent/*` (`routes/agent.ts`, `controllers/agentController.ts`), evidence review demo only. Stream paths end in `/stream` and authenticate via the refresh cookie, since `EventSource` cannot send headers.

### Conversations
- Tables (`db/schema/conversations.ts`): `sessions` (title, `working_set` and `loaded_skills` jsonb, `last_message_at`, run lock, `summary` / `summarized_at`), `session_goals` (which goals a conversation is about: source `tool` for a goal tool call, written in the transaction that saves the reply and skipping missing goals, `preload`, or `inferred` after the conversation; the first source is kept), `messages` (user and assistant; assistant rows keep each turn's narration, `stop_reason` and `loaded_goals`, the dossiers the reply had), `message_tool_calls` (every tool call with arguments, full result, outcome, goal id, `proposal_id` and, for dossier reads, the goal version).
- `services/conversationService.ts` — `sendMessage(userId, sessionId | null, text, opts)` runs one message as one agent run: lock → load or create the session → read history, refresh the working set, load active goals → save the user message → run the goal chat spec → save the assistant message and its tool calls → update the working set and `last_message_at` → unlock.
  - It is split into `prepareMessage` (validate, lock, create the session) and `runPreparedMessage` (the run; unlocks in `finally`), so the HTTP route can answer before the run. `discardPreparedMessage` unlocks a prepared message that will not run and deletes its session if it was new.
  - A session is created by its first message (`sessionId = null`, optional `preloadGoalIds`); there are no empty sessions.
  - One run per session: `sessions.active_run_id` is taken with a conditional update and released in `finally`. A lock older than 10 minutes is treated as stale. A busy session throws `SessionBusyError`.
  - A run that throws still saves an assistant message with `stop_reason = 'error'`, then throws `ConversationRunError` carrying `sessionId` and `runId` (the original error is its `cause`), so a failed first message still yields the new session's id. Errors before the run (empty message, unknown session or preload goal, busy session) are thrown as they are. A cancelled run is not an error: it saves `aborted`, keeps any narration streamed before the cut, and returns normally.
  - Working set after a run: dossier reads add the fresh copy; a write to a goal already in the set marks it most recent (the next run's version check re-renders it); a write to a goal not in the set loads its dossier. Least recently used entries are evicted past 5.
  - After a run, goals the run wrote to are handed to memory upkeep (`opts.jobs`, default `memoryJobs`), which consolidates them 30 s later.
- Goal chat preamble order, stable parts first for prompt caching: system prompt → skills → user memory → history → active goals (with the current time) → proposals → feed card (only when opened from one) → working set → the new message. Prompt version `goal-v7`. The manifest records the loaded skills with versions, the loaded user memory ids and the feed card.
- A new session can be opened from a feed card (`suggestionId`): the card is checked (409 when no longer active), saved as `sessions.origin_suggestion_id`, its goal preloaded and the card marked `chatted` (back to `active` if the prepared message is discarded).
- Delete (`deleteSession`) is permanent and refused while a run holds the session (a lock past its TTL does not count). Messages, tool calls and the summary embedding go through foreign keys; progress, memory changes, user memories and proposals keep the session id, and the UI shows "from a deleted conversation".
- Titles: `services/sessionTitleService.ts` `generateTitle` makes one from the first message (and the reply, when the message is under 10 characters), with `call_site = 'session_title'`. It never throws; it falls back to the cut first message. The controller runs it alongside the reply and sends a `session_title` SSE event; `scripts/chat.ts` sessions get no title. A generated title is written only when the session has none, so a rename always wins.
- Routes: `/api/conversations/*` (`routes/conversations.ts`, `controllers/conversationController.ts`, built with injected deps for tests). `POST /messages` checks run limits, prepares the message and answers 202 with `{ sessionId, runId }`; the run continues in `runRegistry` and the client follows `GET /runs/:runId/stream`. `DELETE /runs/:runId` cancels. Also `GET /` (list, `?q=` searches titles), `GET /:sessionId`, `PATCH /:sessionId` (rename, at most 60 characters), `DELETE /:sessionId`, `GET /config`. Errors: 400 invalid, 404 unknown, 409 busy session, 429 run limit.

### Proposals (changes that need confirmation)
- Changing a goal's title, success criteria or due date, a milestone's due date, or completing or archiving a goal does not apply anything: the tool creates a proposal (`goal_proposals`, `db/schema/proposals.ts`) and the chat shows a confirmation card. Reopening and other edits apply at once.
- `services/proposalService.ts`: `propose` merges a run's changes to one goal into one proposal and supersedes that goal's other pending ones; `apply` runs every operation in one `mutateGoal` and marks the proposal `stale` if a `before` value no longer matches; `reject`. Statuses `pending` / `applied` / `rejected` / `superseded` / `stale`; `expired` is computed on read (7 days, business time).
- The agent resolves a proposal answered in chat with `resolve_proposal`; it cannot confirm one made in the same run (`proposal_same_run`).
- Routes: `POST /api/proposals/:id/confirm` and `/reject` (`routes/proposals.ts`, `controllers/proposalController.ts`); 409 when the session is running, the proposal is no longer pending or it expired.
- Corrections (`correct_progress`, or `correction: true` on update tools) are logged as `kind = 'correction'`.

### Goal and tracking routes
- `/api/goals` (`routes/goals.ts`, `controllers/goalController.ts`): list of goal cards (`?lifecycle=`), goal detail, activity (opaque cursor), memory (`/:goalId/memory`: the dossier text the agent sees and proposals; `/:goalId/memory/changes`: paged change history, `services/memoryService.ts`), and `PATCH /:goalId/todos/:todoId` to check a todo off or reopen it. Panel writes carry no source and show as "from panel".
- `/api/tracking/week` (`routes/tracking.ts`, `controllers/trackingController.ts`): `trackingService.getWeekOverview`, the current UTC week (Monday to Sunday): dated todos due this week or overdue, undated todos, milestones due within 14 days, and each active goal's status and progress count.
- Shared controller helpers: `controllers/httpHelpers.ts` (`requireUserId`, `paramOf`, `sendServiceError`, opaque page cursors `encodeCursor` / `decodeCursor`, `readPageQuery`).

### Goal domain
- Tables (`db/schema/goals.ts`, `tracking.ts`, `memoryChanges.ts`): `goals`, `milestones`, `todos`, `progress_events`, `blockers`, `memory_changes`.
- `services/goalService.ts` — goals (create, update, complete, archive, reopen), milestones and todos. `createGoal` can take initial milestones and todos (a todo points at a milestone by index) and creates them all in one transaction at version 1. `services/trackingService.ts` — progress, todo check-off, blockers, activity, status. `services/dossierService.ts` — the goal dossier, one consistent snapshot of a goal's full current state (`getDossier`), and its version.
- Every write goes through `mutateGoal` (`services/goalMutation.ts`): one transaction that locks the goal row, applies the change, bumps `goals.version` and writes `memory_changes`. Completions (todo, milestone) and progress write a progress event instead of a memory change, so activity shows them once.
- Activity is not a table: it merges `progress_events` with applied `memory_changes` (`repositories/activityRepository.ts`).
- Status (`achieved` / `archived` / `off_track` / `stalled` / `in_progress`) is computed on read by the pure function `domain/goalStatus.ts`; it is never stored.
- Progress within a conversation: `record_progress` with `continue_progress_id` rewrites that entry's summary (`trackingService.continueProgress`: same conversation, kind progress, not yet summarized, else `progress_not_continuable`); its time stays and no memory change is written. `correctProgress` returns `{ event, before }`.
- Goal notes (`db/schema/notes.ts`): `goal_notes` (current Markdown and version) and `goal_note_versions` (every save). `services/goalNotesService.ts`: at most 6000 code points, active goals only, writes go through `mutateGoal` without memory changes. Errors: `stale_version`, `no_match`, `multiple_matches`, `notes_too_long`, `empty_edit`. The format is free; skills only suggest templates.
- Rolling summary: `goals.progress_summary` holds earlier progress; `progress_events.summarized_at` marks the entries folded into it. The dossier shows the summary plus up to 10 unsummarized entries.
- Services throw `NotFoundError` (also for other users' goals) and `DomainValidationError` (with a `code`) from `services/errors.ts`.
- Child-table repositories filter by `goalId` only; services must check ownership through the goal first. The exception is queries with `ByUser` in the name (e.g. `todoRepository.listForWeekByUser`), which span goals and filter by the owner themselves. Likewise `messageRepository` filters by `sessionId` only; check the session's owner first.

### Memory upkeep and retrieval
- `services/memoryUpkeep.ts` — background upkeep inside the server process, enabled by `MEMORY_UPKEEP=on`. No Redis: it sweeps Postgres at startup and every 5 minutes. A goal is due when `updated_at` is later than `consolidated_at`; a conversation when it has been idle 30 minutes with messages newer than its summary. Goals written in a conversation (or from the panel and confirmation cards) are also consolidated 30 s after the last write.
  - Cost controls: a failed item is retried after 5, 10, then 20 minutes and given up on the 4th failure (marked handled until it changes again); at most 20 items per sweep; a sweep stops after 3 failures in a row. Backoff state is in memory.
  - The database is shared between local and production: turn `MEMORY_UPKEEP` on in one place only.
- `services/consolidationService.ts` — `consolidateGoal`: embeds progress entries whose text changed, and once unsummarized entries reach 15 folds those beyond the latest 10 into the summary (`call_site = 'progress_summary'`), re-checking under the goal lock. Records `goals.consolidated_at`.
- `services/sessionSummaryService.ts` — `summarizeSession`: one call (`call_site = 'session_summary'`, `session-summary-v2`) returns JSON with a summary of decisions, reasons and life context (empty when nothing is worth keeping), the active goals the conversation was about, and progress made on them. Plain text is still kept as the summary; broken JSON throws so upkeep retries. Filed under a goal when tool calls and inferred goals together name exactly one. `services/progressExtraction.ts` writes the inferred links and one progress card per goal (skipping goals that already have progress from the conversation and goals not active; an open card from an earlier pass is refreshed, a handled one left alone).
- `evidence_embeddings` (`db/schema/evidence.ts`, pgvector, 1536 dims): progress entries and conversation summaries, one row per source. Embeddings use `text-embedding-3-large` at 1536 dimensions (`lib/embeddings.js`, `lib/embedTexts.ts`); changing the model means re-embedding every row.
- `lib/llmText.ts` — `completeText`: one-shot completion with an `llm_traces` row, for background jobs.

### Feed (`suggestions`)
- Cards on the home feed (`db/schema/suggestions.ts`): `source` `rule` / `extraction` / `reflection`, `kind`, `dedupe_key` (unique per user: one occurrence of a situation), title, body, `chat_opener`, `facts` (numbers computed by the system), `basis`, `actions` (for "Do it"), status `active` / `snoozed` / `dismissed` / `chatted` / `executed` / `resolved` / `expired` / `stale`, `raised_at` (business time).
- Rule cards (`domain/feedRules.ts`, pure): stalled, goal overdue, milestone overdue, milestone due within 3 days with open todos, a blocker at 3, 6, 9... occurrences. Raised when the feed is read (`feedService.listFeed`), not by a job.
- `listFeed` also resolves open cards whose situation is over or whose goal is no longer active, expires extraction and reflection cards after 7 days, wakes snoozed cards, and shows at most 5 (2 per goal) by priority: overdue, stalled, due soon, blocker, extraction, reflection. At most 3 new cards a day (`raiseAllowance`, shared with reflection; extraction cards count but are not held back); a kind dismissed as not relevant 3 times in 30 days is paused 14 days.
- Wording (`services/feedCopy.ts`): new rule cards are worded by one model call (`call_site = 'feed_copy'`) in the language of the user's recent messages, checked to keep every number; English templates when there are no messages, the call fails or a number is dropped.
- "Do it" (`services/suggestionActions.ts`): a whitelist (`add_todo`, `set_todo_due`, `set_milestone_due`, `record_progress`) run on the card's goal in one `mutateGoal`; a changed target or inactive goal makes the card `stale` and writes nothing. The card is claimed first, so it cannot run twice. Writes carry `source_suggestion_id` (memory changes and progress events) and show as "from a feed card"; extraction progress keeps the conversation as its source.
- Reflection (`services/reflectionService.ts`, `call_site = 'reflection'`): in the upkeep sweep after goals and conversations, for a user active since the last reflection, at most once a day (`users.reflected_at`, real time) and not within 30 minutes of a message. Up to 2 cards of kind `insight` / `echo` / `plan_change`; model actions are completed with titles and current values and dropped when they do not fit. No model call without room today or active goals.
- Routes: `/api/feed` (`routes/feed.ts`, `controllers/feedController.ts`): `GET /`, `POST /:id/dismiss` (`reason` `not_now` snoozes 3 days, `not_relevant`, `already_done`; optional `note`), `POST /:id/execute` (409 when handled, or while the card's source conversation is running).

### User memory
- What the agent remembers about the user across goals: `fact`, `preference` or `context` (a situation that holds for a while). Tables `user_memories` and `user_memory_changes` (`db/schema/userMemories.ts`; the change history has no foreign key to the memory).
- `services/userMemoryService.ts`: `remember`, `update` (returns `{ memory, before, changed }`), `archive` (the agent forgets; restorable), `restore`, `deleteByUser` (the user deletes: the row goes and its history keeps no content), `listActive`, `listForPanel`, `listChanges`. Each write is one transaction that locks the user row and logs a change.
  - At most 50 valid memories (active and not past `valid_until`), 300 characters each; `valid_until` must not be before today (business time). Errors: `memory_full`, `content_too_long`, `invalid_content`, `invalid_date`, `memory_not_active`, `memory_already_active`.
- Agent tools `remember`, `update_memory`, `forget` write directly, without confirmation. Memories are written as distilled, subjectless statements in the user's language ("Studies best in the morning"), not the user's own words; goal tools keep the user's wording. Every valid memory is in the context on every run.
- Routes: `/api/user-memory` (`routes/userMemory.ts`, `controllers/userMemoryController.ts`): `GET /` (valid, expired, archived, source conversation titles, limits), `POST /`, `PATCH /:memoryId`, `POST /:memoryId/restore`, `DELETE /:memoryId`, `GET /changes` (cursor). Panel writes carry no source.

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
- Each database round trip costs about 130 ms (Supabase in `ap-south-1`), so count round trips:
  - Parameterized queries run as prepared statements (`db/preparedClient.ts`); this needs the session pooler (port 5432). Restart the server after a migration that changes a table.
  - Read child rows for many goals in one query (`listByGoalIds`, `inArray`), never one query per goal in a loop.
  - Send independent reads together with `Promise.all`, also inside a transaction (postgres.js pipelines them on its connection).

## Business Clock

- Business time (idle days, due dates, feed generation) comes from `now()` in `backend/lib/clock.ts`. Do not call `new Date()` / `Date.now()` directly for it.
- Exception: measuring elapsed time (latency, timeouts, deadlines) keeps using real time. Existing timing in the agent loop and runRegistry stays as is.
- Tests override it with `setClockForTests(fn)` and restore with `resetClock()`.
- Audit columns (`created_at` / `updated_at`) use real time, with one exception: `goals.created_at` is business time, set from `now()` by `createGoal`. Status rules count idle days from it. `goals.consolidated_at` is real time, compared with `updated_at`.
- Calendar dates (`due_date`) are `'YYYY-MM-DD'` strings, and "today" is computed in UTC (`domain/dates.ts`) until users have a time zone.

## Conventions

- Background work runs as in-process sweeps over Postgres state (see Memory upkeep), not BullMQ: idle BullMQ workers poll Redis constantly. If a BullMQ queue is ever added, its name starts with `goal-` so it never collides with the old production queues `ai-processing` / `report-generation`.

## Frontend Structure

- **State**: Redux for auth (`authSlice`); TanStack Query client in `src/library/queryClient.ts`
- **Styling**: SCSS modules per component; design tokens in `src/styles/_token.scss`
- **Routes**: `/` (LandingPage), `/login`, `/register`; inside `components/AppShell` (sidebar with conversation history, a drawer below 768px): `/home` (composer and feed; `?goal=<id>` preloads a goal, `?suggestion=<id>` opens a conversation from a feed card with its opener prefilled), `/c/:sessionId` (chat), `/goals` (`?show=`), `/goals/:goalId` (`?tab=notes`, `?tab=activity` or `?tab=memory`), `/tracking`, `/memory`; `/agent` (`pages/AgentDemo`) stays outside the shell — all protected except landing/auth
- **Auth flow**: On mount, `AppContent` attempts token refresh via `/auth/refresh`. `ProtectedRoute` handles redirect; landing/login/register stay accessible without auth. `api/axios.ts` retries a 401 once after refreshing.
- **API layer**: `src/api/conversations.ts`, `goals.ts`, `tracking.ts`, `proposals.ts`, `userMemory.ts`, `feed.ts` (each exports its query keys where it has queries); response types in `src/types/api.ts`, SSE types in `src/types/stream.ts`.
- **Chat**: `useConversationStream` follows a run over `EventSource` and refreshes queries when it ends; the stream is closed on error, never reconnected (a reconnect would replay the whole run). Components in `components/Chat/` (message list, expandable tool call chips with search hits, proposal cards, "Saved to memory" markers (with "About you" when a reply wrote a user memory), composer, dev fault panel); `useProposalAction` confirms or rejects a card.
- **Goals and tracking**: components in `components/Goals/` (including `MemoryTab` and `NotesPanel`, the rendered notes with the timeline); `useTodoToggle` checks todos off with an optimistic update of the detail and week caches.
- **Feed**: `components/Feed/` (`FeedList` with placeholder cards while loading, `FeedCard` with Dismiss / Chat / Do it, `DismissMenu`). The feed is refreshed after a reply, a proposal answer or a todo toggle.
- **Sidebar**: `components/AppShell/ConversationItem.tsx`: full title on hover, a menu to rename (inline) or delete (`components/ConfirmDialog.tsx`, a centered dialog); deleting the open conversation goes to `/home`.
- **Memory page**: `pages/Memory/MemoryPage.tsx` and `components/Memory/` (item with inline edit and delete confirmation, add/edit form, change history); `useUserMemoryActions` holds the writes.
- **Agent stream**: `useAgentStream` opens an `EventSource` to `/agent/runs/:runId/stream`.
- **API errors**: use `getApiErrorMessage()` from `src/utils/apiErrorMessage.ts`.
- **Dates**: display helpers in `src/utils/dates.ts`; times show in the browser's time zone.

## Environment

Backend (`backend/.env`):
- `DATABASE_URL` — Supabase session pooler connection string
- `OPENAI_API_KEY` — read implicitly by the OpenAI SDK
- `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`
- `REDIS_URL` (or `REDIS_HOST` / `REDIS_PORT`) — only the disabled MCP OAuth code uses Redis
- `MEMORY_UPKEEP` (optional, `on` to run memory upkeep and reflection; one environment only)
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
