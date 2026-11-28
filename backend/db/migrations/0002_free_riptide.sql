CREATE TABLE "message_tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"session_id" text NOT NULL,
	"turn" integer NOT NULL,
	"seq" integer NOT NULL,
	"name" text NOT NULL,
	"arguments" jsonb,
	"result" jsonb,
	"ok" boolean NOT NULL,
	"error_code" text,
	"goal_id" text,
	"goal_version" integer,
	"duration_ms" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"run_id" text,
	"turns" jsonb,
	"stop_reason" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"title" text,
	"working_set" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_tool_calls" ADD CONSTRAINT "message_tool_calls_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_tool_calls_message_turn_seq_idx" ON "message_tool_calls" USING btree ("message_id","turn","seq");--> statement-breakpoint
CREATE INDEX "message_tool_calls_session_occurred_idx" ON "message_tool_calls" USING btree ("session_id","occurred_at");--> statement-breakpoint
CREATE INDEX "messages_session_occurred_idx" ON "messages" USING btree ("session_id","occurred_at");--> statement-breakpoint
CREATE INDEX "sessions_user_last_message_idx" ON "sessions" USING btree ("user_id","last_message_at" DESC NULLS LAST);