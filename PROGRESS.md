# Twiggy Genie — Development Progress

Last updated: 2026-12-21 (IST)
Target: Saturday, 26 December 2026, 8 PM IST (internal)
Official deadline: Sunday, 27 December 2026, 11:59 PM IST (verify on challenge portal)

## 1. Current state

- [x] Initial planning and architecture prepared.
- [x] Verify repository structure, planning documents and supplied dataset.
- [ ] Implement and verify application modules.

Current task: T05 - Per-user persistent cart and deterministic validations (verified against MongoDB Atlas and regression-tested).
T00 inspection, T01 backend scaffold and T02 Restaurant/Dish schemas plus idempotent dataset seed are verified. Dataset seeding was run twice and validated against the connected database.

## 2. Task tracker

Use NOT STARTED / IN PROGRESS / BLOCKED / IMPLEMENTED (UNVERIFIED) / VERIFIED.
Only mark VERIFIED when relevant checks have actually passed.

| ID | Task | Status |
| --- | --- | --- |
| T00 | Project inspection and dataset inventory | VERIFIED |
| T01 | Express scaffold, configuration, health endpoint, MongoDB connection | VERIFIED |
| T02 | MongoDB schemas, indexes, idempotent dataset seeding | VERIFIED |
| T03 | Authentication, profiles, addresses, preferences and eval token | VERIFIED |
| T04 | Restaurant discovery, filters, menu, ETA | VERIFIED |
| T05 | Per-user cart and validations | VERIFIED |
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

- Active task: T05 complete and verified; order lifecycle remains unstarted.
- Last completed task: T05 persistent owner-scoped cart with catalog revalidation, profile safety, server pricing, budget cap, and optimistic version checks.
- Changed files in this pass: ARCHITECTURE.md, PROGRESS.md, backend/src/app.js, backend/src/models/Cart.js, backend/src/routes/cartRoutes.js, backend/src/services/cartService.js, backend/tests/cartModels.test.js, backend/tests/atlas.integration.test.js, backend/package.json, docs/AI_USAGE_LOG.md.
- Checks run: `backend/npm test` passed database, catalog, Cart schema, auth/eval, and catalog API tests. `backend/npm run test:atlas` passed existing auth/catalog checks and cart add/update/remove/clear, canonical pricing, supplied-price rejection, invalid quantity, budget, diet, allergen, closed-store, stale-version and cross-user checks; script cleaned all 4 temporary users and their carts. `git diff --check` passed.
- Known blockers: none for T05. Atlas integration test uses catalog fixtures discovered from the live seeded Atlas database.
- Next action: owner review; T06 preview/order lifecycle is not implemented.
- Git commit: Not created.

## 5. Development log

| Date (IST) | Task | Changes / decisions | Verification | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-21 | Planning | Initial architecture and task tracking prepared | Implementation not tested | - |
| 2026-12-21 | T01 | Added ESM Express scaffold and startup-gated Mongoose connection | Missing-URI test passed; Atlas startup and health endpoint passed on port 5001; audit 0 vulnerabilities | - |
| 2026-12-21 | T02 | Added Restaurant and Dish Mongoose schemas and local dataset validation test; T02 remains in progress pending review and later seed work | `npm test` passed missing-URI test and all dataset/schema checks (120 restaurants, 3,000 dishes) | - |
| 2026-12-21 | T02 | Added validated idempotent bulk upsert seed script; restaurants are upserted before dishes, and seed verifies supplied catalog counts and relationships | `npm run seed` passed twice against configured database; `npm test` passed | - |
| 2026-12-21 | T03 | Added User schema, bcrypt password hashing, normalized signup/login, JWT bearer middleware with algorithm/issuer/audience/expiry validation, and authenticated `GET /api/auth/me`; T03 remains in progress | `npm test` passed auth cases (signup, duplicate email, login, wrong password, safe profile, valid/invalid/missing tokens), database guard and catalog regression. Auth routes exercised with an in-process model stub; MongoDB persistence not tested. Production dependency audit: 0 vulnerabilities; full audit has 4 (2 moderate, 2 critical). | - |
| 2026-12-21 | T03 | Added authenticated profile retrieval/update and owner-scoped address add/edit/delete/default selection, with profile and coordinate validation. T03 remains in progress; evaluation-token creation is pending. | `npm test` passed authentication, profile/address validation, and cross-user checks using in-process model stubs; database and catalog regressions passed. `npm audit` found 0 vulnerabilities. Prior four audit findings did not reproduce; no dependency changes needed. | - |
| 2026-12-21 | T03 | Added public `POST /api/eval/token`, fresh non-login eval identities, saved diet/allergens/city/budget, and selected synthetic city-centre default addresses labelled `city_default`. | `npm test` passed invalid profiles, all four diets, exact token-only response, token use through `GET /api/auth/me`, fresh identity creation, persisted profile/default-address values and isolation. Uses an in-process model stub; Atlas persistence is unverified, so T03 remains in progress. | - |
| 2026-12-21 | T03 | Added repeatable `npm run test:atlas` integration coverage using actual backend/.env Atlas and JWT configuration; no implementation bug found. | Atlas run passed all auth/profile/address/eval checks and removed 4 test-created users by captured IDs. `npm test` regression suite passed. T03 VERIFIED. | - |
| 2026-12-21 | T04 | Added authenticated restaurant search/detail and menu APIs with bounded pagination, strict filters, original catalog IDs, and profile-based eligible dish checks; ETA excluded from this pass. | `npm test` passed all backend checks, including stub-backed catalog HTTP tests for safe filtering, unknown allergen tags, invalid inputs and missing IDs. Atlas catalog query execution not run. T04 remains IN PROGRESS. | - |
| 2026-12-21 | T04 | Added Haversine distance and simulated ETA (20 km/h) from the selected default address; restaurant ETA uses the minimum preparation time among profile-eligible dishes. Distance/ETA filters run before pagination, with distance/ETA sorting and nulls for unknown coordinates. | `npm test` passed database, catalog model, auth/eval and catalog API tests, including distance calculation, travel/prep ETA, exact ETA boundary, sorting, missing coordinates and combined filters. Atlas catalog query execution not run; T04 remains IN PROGRESS. | - |
| 2026-12-21 | T04 | Added live Atlas catalog integration assertions for discovery, menu, profile constraints, selected address, distance, prep aggregation, ETA filtering/sorting and temporary-user cleanup. | `npm run test:atlas` passed all auth/profile/eval and T04 catalog integration checks; removed 4 temporary users. `npm test` also passed. T04 VERIFIED. | - |
| 2026-12-21 | T05 | Added unique per-user Cart model, authenticated cart routes and reusable service operations. Canonical catalog prices and current profile rules are rechecked; cart mutations require the current version and enforce one restaurant, open status, city, diet/Jain/allergen rules, quantity 1–99 and profile budget. Updated the architecture quantity/version contract. | `backend/npm test` passed including Cart schema validation. `backend/npm run test:atlas` passed API operations and price, budget, diet, allergen, closed restaurant, concurrency-version and isolation checks against the configured Atlas database; 4 temporary users and tracked carts were removed. T05 VERIFIED. | - |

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
