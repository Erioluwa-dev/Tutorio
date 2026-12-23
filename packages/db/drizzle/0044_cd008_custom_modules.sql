DROP INDEX "module_institution_code_uq";--> statement-breakpoint
ALTER TABLE "class_drop" ADD COLUMN "map_extended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "module" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "module" ADD CONSTRAINT "module_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "module_owner_institution_code_uq" ON "module" USING btree ("owner_user_id","institution","code") WHERE "module"."owner_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "module_institution_code_uq" ON "module" USING btree ("institution","code") WHERE "module"."owner_user_id" is null;