# Twiggy Genie — Development Progress

Last updated: 2026-12-21 (IST)
Target: Saturday, 26 December 2026, 8 PM IST (internal)
Official deadline: Sunday, 27 December 2026, 11:59 PM IST (verify on challenge portal)

## 1. Current state

- [x] Initial planning and architecture prepared.
- [x] Verify repository structure, planning documents and supplied dataset.
- [ ] Implement and verify application modules.

Current task: T03 - Authentication, profiles and eval token (not started).
T00 inspection, T01 backend scaffold and T02 Restaurant/Dish schemas plus idempotent dataset seed are verified. Dataset seeding was run twice and validated against the connected database.

## 2. Task tracker

Use NOT STARTED / IN PROGRESS / BLOCKED / IMPLEMENTED (UNVERIFIED) / VERIFIED.
Only mark VERIFIED when relevant checks have actually passed.

| ID | Task | Status |
| --- | --- | --- |
| T00 | Project inspection and dataset inventory | VERIFIED |
| T01 | Express scaffold, configuration, health endpoint, MongoDB connection | VERIFIED |
| T02 | MongoDB schemas, indexes, idempotent dataset seeding | VERIFIED |
| T03 | Authentication, profiles, addresses, preferences and eval token | NOT STARTED |
| T04 | Restaurant discovery, filters, menu, ETA | NOT STARTED |
| T05 | Per-user cart and validations | NOT STARTED |
| T06 | Order preview, confirmations, placement, cancellation, status simulator | NOT STARTED |
| T07 | Python MCP server and eight tools; real client integration tests | NOT STARTED |
| T08 | LangGraph agent, multi-turn conversation, clarification, confirmation | NOT STARTED |
| T09 | End-to-end guardrail tests, injection resistance and security hardening | NOT STARTED |
| T10 | React Vite frontend and complete user journeys | NOT STARTED |
| T11 | Intent evaluation, metrics and regression report | NOT STARTED |
| T12 | Streaming traces, preference memory, live tracking | NOT STARTED |
| T13 | Voice, Hinglish, group ordering and contextual suggestions | NOT STARTED |
| T14 | Deployment, incognito smoke tests, README and walkthrough | NOT STARTED |

Implement safety constraints alongside each relevant feature; T09 verifies and hardens them, not postpones them. Follow PLAN.md for feature priorities and schedule; this tracker is for handoff and may be subdivided into smaller tasks.

## 3. Baseline decisions

- JavaScript (React + Vite, Node.js + Express + Mongoose) and MongoDB Atlas.
- Python AI service (FastAPI, MCP SDK, LangGraph).
- Separate frontend/, backend/ and ai-service/ dependencies; respect existing folder names and ARCHITECTURE.md.
- Backend is the commerce and safety authority; web and MCP share the same rules.
- Official dataset IDs and raw files must be preserved. Do not invent dataset records.
- Never store or print credentials. Use environment variables and non-secret examples.
- Required features first; bonus work must not break the core.
- No unnecessary vector database, RAG or model training unless later justified and approved.
- New architecture decisions must be recorded below and reflected in the relevant planning docs when necessary.

## 4. Latest handoff

- Active task: T03 (not started)
- Last completed task: T02 Restaurant/Dish schemas, indexes and idempotent seeding (verified).
- Changed files: backend/src/models/Restaurant.js, backend/src/models/Dish.js, backend/tests/catalogModels.test.js, backend/scripts/seed.js, backend/package.json, PROGRESS.md.
- Checks run: `npm run seed` passed twice; each run verified 120 supplied restaurants, 3,000 supplied dishes, 25 unique dishes per restaurant and valid supplied references. `npm test` passed missing-URI and full local schema/dataset checks.
- Known issues/blockers: none for T02. `intents.json` unchanged. Workspace has no Git repository metadata, so Git status/diff remain unavailable.
- Next action: begin T03 only after owner review.
- Git commit: Not created.

## 5. Development log

| Date (IST) | Task | Changes / decisions | Verification | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-21 | Planning | Initial architecture and task tracking prepared | Implementation not tested | - |
| 2026-12-21 | T01 | Added ESM Express scaffold and startup-gated Mongoose connection | Missing-URI test passed; Atlas startup and health endpoint passed on port 5001; audit 0 vulnerabilities | - |
| 2026-12-21 | T02 | Added Restaurant and Dish Mongoose schemas and local dataset validation test; T02 remains in progress pending review and later seed work | `npm test` passed missing-URI test and all dataset/schema checks (120 restaurants, 3,000 dishes) | - |
| 2026-12-21 | T02 | Added validated idempotent bulk upsert seed script; restaurants are upserted before dishes, and seed verifies supplied catalog counts and relationships | `npm run seed` passed twice against configured database; `npm test` passed | - |

Append a short row after every implementation task. Keep exact commands and outcomes when useful; distinguish passed, failed and not run.

## 6. Decisions and open questions

| Decision / question | Resolution | Status |
| --- | --- | --- |
| Actual folder names and existing files | Existing backend/frontend/ai-service/dataset folders and supplied docs/dataset files inspected | Resolved |
| Dataset location and field consistency | Verify official files and references | Open |
| Runtime versions and package installation | Verify during relevant setup | Open |
| Deployment and provider configuration | Validate before committing to public hosting | Open |

## 7. Test and evaluation evidence

Backend checks: `npm test` passed missing-URI rejection; startup without `MONGODB_URI` exited 1 without listening; configured Atlas connection succeeded; `GET /api/health` returned HTTP 200 and `{"status":"ok"}`; `npm audit` found 0 vulnerabilities.

Record real test commands, results, failures, fixes and outstanding tests. For actual intent evaluation, preserve the fixtures, run results and metric definitions in the evaluation directory. Never fabricate scores or mark missing checks as passing.

## 8. Instructions for every Codex handoff

1. Read AGENTS.md, PLAN.md, ARCHITECTURE.md and this file before editing.
2. Inspect relevant existing code and git status; do not overwrite unrelated work.
3. Work only on the task explicitly authorized in the current prompt.
4. Run focused checks and relevant regression tests; report what was not run.
5. Update the task tracker, latest handoff and development log after implementation (unless the task is explicitly read-only).
6. Record changed files, important design decisions, blockers and the next recommended task.
7. Do not claim completion without evidence, add secrets, or make Git commits unless authorized.
8. Stop after the requested task; wait for the next user prompt.
9. Keep this file concise; use separate test reports for detailed evidence.

The user controls task progression, review and Git commits. A new Codex thread can resume from these documents and the actual repository, without relying on the old conversation.
