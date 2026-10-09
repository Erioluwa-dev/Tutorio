-- Rubrics become structured JSON. The old plain-text rubric cannot be cast, and db:seed rewrites every rubric, so clear it.
ALTER TABLE "question" ALTER COLUMN "rubric" SET DATA TYPE jsonb USING NULL::jsonb;
