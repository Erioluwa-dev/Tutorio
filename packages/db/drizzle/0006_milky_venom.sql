CREATE TYPE "public"."entailment_review_status" AS ENUM('pending', 'accepted', 'rejected');--> statement-breakpoint
CREATE TABLE "entailment_review" (
	"id" text PRIMARY KEY NOT NULL,
	"fact_card_id" text NOT NULL,
	"question_id" text NOT NULL,
	"status" "entailment_review_status" DEFAULT 'pending' NOT NULL,
	"reviewer" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "entailment_review" ADD CONSTRAINT "entailment_review_fact_card_id_fact_card_id_fk" FOREIGN KEY ("fact_card_id") REFERENCES "public"."fact_card"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entailment_review" ADD CONSTRAINT "entailment_review_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "entailment_review_pair_uq" ON "entailment_review" USING btree ("fact_card_id","question_id");--> statement-breakpoint
CREATE INDEX "entailment_review_status_idx" ON "entailment_review" USING btree ("status");--> statement-breakpoint
CREATE INDEX "entailment_review_card_idx" ON "entailment_review" USING btree ("fact_card_id");