ALTER TABLE "question_template" ADD COLUMN "body" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "question" ADD CONSTRAINT "question_template_id_question_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."question_template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "question_template_idx" ON "question" USING btree ("template_id");--> statement-breakpoint
ALTER TABLE "question_template" ADD CONSTRAINT "question_template_code_hash_unique" UNIQUE("code_hash");