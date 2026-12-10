CREATE TABLE "session_goals" (
	"session_id" text NOT NULL,
	"goal_id" text NOT NULL,
	"source" text NOT NULL,
	"first_linked_at" timestamp with time zone NOT NULL,
	"last_linked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "session_goals_session_id_goal_id_pk" PRIMARY KEY("session_id","goal_id")
);
--> statement-breakpoint
ALTER TABLE "session_goals" ADD CONSTRAINT "session_goals_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_goals" ADD CONSTRAINT "session_goals_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_goals_goal_idx" ON "session_goals" USING btree ("goal_id");--> statement-breakpoint
-- Backfill from goal tool calls already saved.
INSERT INTO "session_goals" ("session_id", "goal_id", "source", "first_linked_at", "last_linked_at")
SELECT c."session_id", c."goal_id", 'tool', min(c."occurred_at"), max(c."occurred_at")
FROM "message_tool_calls" c
JOIN "sessions" s ON s."id" = c."session_id"
JOIN "goals" g ON g."id" = c."goal_id"
WHERE c."goal_id" IS NOT NULL
GROUP BY c."session_id", c."goal_id";