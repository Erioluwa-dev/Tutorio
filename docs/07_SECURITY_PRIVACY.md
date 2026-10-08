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

## Academic integrity
The system should support learning rather than cheating.

Provide configurable modes (MVP ships Learning and Practice; Exam and Assignment are post-MVP):
- Learning mode: assistance allowed
- Practice mode: hints
- Exam mode: restricted assistance
- Assignment mode: guided reasoning rather than direct submission-ready answers

## Minors
If the product is used by minors, additional legal/product requirements must be reviewed before launch, including consent, data retention, parental controls where applicable, and jurisdiction-specific education/privacy obligations.

## High-stakes caution
Do not represent AI mastery estimates as official academic grades or professional certification.

## Logging
Do not log raw student answers or documents unnecessarily. Separate operational telemetry from educational content and define retention policies.
