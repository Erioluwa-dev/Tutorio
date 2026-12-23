ALTER TABLE "module_sheet" DROP CONSTRAINT "module_sheet_kind_topic";--> statement-breakpoint
DROP INDEX "module_sheet_user_module_topic_uq";--> statement-breakpoint
ALTER TABLE "module_sheet" ADD COLUMN "drop_id" text;--> statement-breakpoint
ALTER TABLE "module_sheet" ADD CONSTRAINT "module_sheet_drop_id_class_drop_id_fk" FOREIGN KEY ("drop_id") REFERENCES "public"."class_drop"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "module_sheet_user_module_topic_uq" ON "module_sheet" USING btree ("user_id","module_id","kind",coalesce("outline_topic", 0),coalesce("drop_id", ''));--> statement-breakpoint
ALTER TABLE "module_sheet" ADD CONSTRAINT "module_sheet_kind_topic" CHECK (("module_sheet"."kind" = 'summary' and "module_sheet"."outline_topic" is null and "module_sheet"."drop_id" is null)
      or ("module_sheet"."kind" = 'revision' and "module_sheet"."outline_topic" is not null and "module_sheet"."outline_topic" > 0 and "module_sheet"."drop_id" is null)
      or ("module_sheet"."kind" = 'class' and "module_sheet"."outline_topic" is null and "module_sheet"."drop_id" is not null));