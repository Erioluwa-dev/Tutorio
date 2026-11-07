# 07 — Security, Privacy & Safety

## Student data
Treat student learning records as sensitive educational data.

Principles:
- collect only necessary data
- isolate users by authorization
- encrypt data in transit and at rest
- never expose one student's data to another
- provide deletion/export paths
- keep audit logs for privileged operations

## Third-party model providers
Student answers and context are sent to an external LLM provider.

Before choosing a provider (O-005), confirm:
- the provider does not train on API data, or this can be disabled
- data retention period and region
- a data processing agreement is available

OpenRouter requests must set `provider.data_collection: "deny"` so requests are only routed to providers that do not retain or train on prompts.

Send the minimum context each agent needs. Do not send user identifiers or profile data to the provider.

## AI safety
Model output is untrusted.

Never:
- execute model-generated shell commands automatically
- let model output directly modify authorization
- trust model-generated URLs blindly
- allow arbitrary tool access from student prompts
- execute student-submitted code outside a sandbox (MVP does not execute student code at all)

## Prompt injection
Uploaded notes, websites, and documents may contain instructions intended for the model.

Treat retrieved content as data, not instructions.

## Uploads, photos and voice (T-006)
Applies to T-004, T-005 and T-007 (`11_INPUT_OUTPUT_AND_TOOLS.md`).

- **Limits.** Accept only allowlisted types (PDF, DOCX, PNG, JPEG, WebP, HEIC), checked by content sniffing, not file extension. Cap size per file (10 MB) and per student per day. Reserve daily file/byte and photo allowances atomically before storage or provider calls; failed requests still consume reservations, independently of telemetry. Reservations expire after 24 hours. Reject anything else with a friendly message.
- **Photos of working (T-004).** Transcribe, then discard the image: it is held in memory or temporary storage only until the student confirms the transcript. Only the confirmed text is stored as the attempt.
- **Uploaded notes (T-005).** Store files privately per student in object storage, never in public buckets; access only through signed, short-lived URLs checked against the owner. Extracted text and embeddings belong to the student and are deleted with the file and with the account.
- **Faces and personal details.** Tell students before upload not to include faces, names or ID documents. Do not run face recognition or keep image metadata (strip EXIF, including location).
- **Providers.** Send images and documents only to gateway targets that meet the provider rules above; never include user identifiers with them.
- **Untrusted content.** Transcribed and extracted text is fenced as data in every prompt and never changes the system's instructions, grading mode or hint level.
- **Voice (T-007).** Speech recognition uses the browser's Web Speech API; our servers receive only the text the student submits, and we never record or upload audio. Some browsers (Chrome) send the audio to their own vendor's speech service, so the privacy notice must say so.
- **Logging.** Never log file contents, images, transcripts or extracted text; log only type, size, outcome and timing.
- **Minors.** Uploads and photos are covered by the review in the Minors section below before launch to minors.

## Academic integrity
The system should support learning rather than cheating.

Provide configurable modes (MVP ships Learning and Practice; Exam and Assignment are post-MVP):
- Learning mode: assistance allowed
- Practice mode: hints
- Exam mode: restricted assistance
- Assignment mode: guided reasoning rather than direct submission-ready answers

## Ask the tutor and admin access (T-012, U-006)

- Tutor messages are sent to the model provider fenced as untrusted data and are not stored by Tutorio; `agent_run` keeps only ids, counts, status and cost, as for every call. Each message counts toward the session's call budget.
- A tutor reply that contains the current question's answer is replaced, so the tutor cannot be used to skip the hint ladder.
- `/admin` is open only to emails listed in `ADMIN_EMAILS` and returns 404 to everyone else. It shows totals and the review queue, never student answers or personal details. Sign-up does not verify email yet, so list an address only after its account exists.

## Minors
If the product is used by minors, additional legal/product requirements must be reviewed before launch, including consent, data retention, parental controls where applicable, and jurisdiction-specific education/privacy obligations.

## High-stakes caution
Do not represent AI mastery estimates as official academic grades or professional certification.

## Logging
Do not log raw student answers or documents unnecessarily. Separate operational telemetry from educational content and define retention policies.
