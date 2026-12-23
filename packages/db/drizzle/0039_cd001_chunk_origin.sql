CREATE TYPE "public"."material_chunk_origin" AS ENUM('text', 'transcribed', 'ai_described');--> statement-breakpoint
ALTER TABLE "material_chunk" ADD COLUMN "origin" "material_chunk_origin" DEFAULT 'text' NOT NULL;--> statement-breakpoint
-- Passages already read by a model from a picture or scan are transcribed text, not a text layer.
UPDATE "material_chunk" SET "origin" = 'transcribed' WHERE "upload_id" IN (SELECT "id" FROM "material_upload" WHERE "extraction" = 'ai');
