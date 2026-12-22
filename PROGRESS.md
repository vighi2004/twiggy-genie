# Twiggy Genie — Development Progress

Last updated: 2026-12-22 (IST)
Target: Saturday, 26 December 2026, 8 PM IST (internal)
Official deadline: Sunday, 27 December 2026, 11:59 PM IST (verify on challenge portal)

## 1. Current state

- [x] Initial planning and architecture prepared.
- [x] Verify repository structure, planning documents and supplied dataset.
- [ ] Implement and verify application modules.

Current task: T08 is not started; T07's authenticated MCP service and same-origin evaluation-token proxy are verified locally.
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
| T06 | Order preview, confirmations, placement, cancellation, status simulator | VERIFIED |
| T07 | Python service scaffold, MCP server and eight tools; real client integration tests | VERIFIED (LOCAL ONLY) |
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

- Active task: T08 (not started); T07's Python service, authenticated Streamable HTTP transport and all eight mandatory MCP tools are verified locally. This does not verify a public deployment.
- Last verified task: T06 order preview, placement, owner-scoped history/detail/tracking, persisted simulated progression and cancellation.
- Changed files in the current T07 routing pass: `ai-service/app/main.py`, `ai-service/app/backend_client/client.py`, `ai-service/app/routes/eval_token.py`, `ai-service/tests/test_mcp_http.py`, `ai-service/tests/live_eval_origin_smoke.py`, `ARCHITECTURE.md`, `PROGRESS.md`, `docs/AI_USAGE_LOG.md`.
- Checks run: with `UV_CACHE_DIR` set to `ai-service/.uv-cache`, `uv lock --check` passed and `uv run --frozen pytest -q -p no:cacheprovider` passed 5 tests. `uv run --frozen -m tests.live_eval_origin_smoke` passed: an actual token was created at the FastAPI origin, then official MCP SDK initialize/list/tool call succeeded on that same origin; cleanup removed 1 user and no commerce records. The full-flow test `uv run --frozen -m tests.live_mcp_e2e` passed and cleaned 3 users, 1 order, 3 carts and 3 confirmations. `backend/npm test` passed again this pass; `backend/npm run test:atlas` passed in the immediately preceding T07 verification (6 users cleaned). `git diff --check` passed.
- Known gaps: T07 mandatory cart tools increment quantities but cannot lower/remove/swap; public HTTPS deployment, external ingress and Atlas reachability from a host are not tested. LangGraph/frontend remain out of scope.
- Next action: T08 after review; public deployment must still receive a separate real-origin smoke test.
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
| 2026-12-21 | T06 preview slice | Added owner-scoped Order and Confirmation schemas; a protected preview revalidates cart, restaurant, address, diet/allergens, budget and catalog prices, calculates ETA from selected dishes, saves a five-minute high-entropy snapshot-bound confirmation, and flags totals above ₹2,000. Profile mutations now increment `profileVersion`. T06 remains IN PROGRESS; placement/lifecycle are not implemented. | `backend/npm test` passed all suites, including preview validation, owner isolation, binding/hash, expiry boundary, selected-item ETA, authoritative price and high-value checks. `backend/npm run test:atlas` passed existing auth/catalog/cart regressions and cleaned 4 temporary users. No Atlas preview writes run. | - |
| 2026-12-21 | T06 placement and high-value approval | Added separate authenticated high-value approval persistence and transaction-backed placement. Placement checks owner, expiry, one-use state, cart/profile versions, exact current snapshot, catalog availability/prices/eligibility, address and budget; atomically creates a `PLACED` order, consumes confirmation and clears/increments the cart. Updated the architecture API contract. T06 remains IN PROGRESS. | `backend/npm test` passed unit/model/API regressions including success, replay, stale/expired/foreign, approval and simulated rollback. `backend/npm run test:atlas` passed persistence/index, concurrent placement (one success), replay, cross-user, high-value approval, stale/expiry and rollback assertions; cleaned 6 temporary users and associated order/confirmation/cart records. No cancellation/status simulation, MCP or agent added. | - |
| 2026-12-21 | T06 lifecycle completion | Added owner-scoped history, detail, tracking and cancellation services/routes. Orders persist immutable ETA-derived lifecycle milestones; reads conditionally persist every due transition and cancellation is allowed only before `OUT_FOR_DELIVERY`. `CANCELLED` and `DELIVERED` remain terminal; API explicitly labels delivery simulation. Updated architecture intervals and endpoints. T06 VERIFIED. | `backend/npm test` passed lifecycle progression, history, owner isolation, valid/invalid cancellation, terminal state, duplicate-transition and race tests. `backend/npm run test:atlas` passed real history/detail/tracking/cancellation, all four persisted status transitions, terminal checks, concurrent dispatch/cancel and repeated reads after HTTP listener restart; existing commerce regressions passed, and test records were cleaned. `git diff --check` passed. No MCP, agent, frontend or SSE implemented. | - |
| 2026-12-22 | T07 scaffold | Initialized an isolated Python service project under `ai-service/` with environment settings, FastAPI health route, modular package boundaries and a focused health test. MCP tools, auth forwarding, business logic and agent code are not part of this slice. | Dependency installation and runtime checks pending. | - |
| 2026-12-22 | T07 order tools | Added typed `place_order`, `track_order` and `cancel_order`. Placement sends only the caller-supplied confirmation ID once; it never creates a preview, grants approval or retries. Structured backend errors retain approval-required, expiry, stale, consumed and ownership distinctions. Tracking returns simulated status, ETA and history; cancellation returns safe status fields and preserves Express cutoff/terminal rules. | Real official MCP SDK client over HTTP discovered all eight mandatory tools and exercised successful preview/place/track/cancel, confirmation failure cases, duplicate placement, high-value rejection, foreign order access, cancellation cutoff and terminal states with evaluation users. Exact test-owned cleanup removed 3 users, 2 orders, 2 carts and 4 confirmations. `.venv\\Scripts\\python.exe -m pytest -q -p no:cacheprovider` passed 5 tests; `backend/npm test` passed; `git diff --check` passed. `uv lock --check` could not acquire the shared global cache lock (access denied). T07 remains IN PROGRESS. | - |
| 2026-12-22 | T07 complete local MCP integration | Added typed safe order summaries to placement/tracking/cancellation, preserving IDs, items/quantities, totals, status, ETA/history and cancellation eligibility; added an explicit MCP whitelist for Express item details. Added reusable `tests.live_mcp_e2e` that launches local Express and MCP HTTP, creates actual evaluation tokens and cleans only IDs it created. | `UV_CACHE_DIR=.uv-cache uv lock --check` passed without using/deleting the shared cache. `uv run --frozen pytest -q -p no:cacheprovider` passed 5; `uv run --frozen -m tests.live_mcp_e2e` passed actual SDK discovery/schema checks, auth, concurrent isolation, diet/allergen, add quantity edits, stale/foreign confirmation, full preview/place/track/cancel, high-value block; cleanup removed exactly 3 users/1 order/3 carts/3 confirmations. `backend/npm test` and `backend/npm run test:atlas` passed; Atlas suite cleaned 6 test users. `git diff --check` passed. T07 VERIFIED for local implementation only. Lower-quantity/remove/swap MCP editing remains a documented gap, and public same-origin routing/deployment is not verified. | - |
| 2026-12-22 | T07 same-origin evaluation token proxy | Added only `POST /api/eval/token` to FastAPI. It validates the profile shape and sends one request through the lifespan-owned HTTPX client to the fixed Express eval endpoint; response status is preserved and successful bodies must be exactly `{token}`. Validation responses do not echo submitted values. MCP auth and `/health` remain unchanged. Confirmed `.venv/`, `.uv-cache/` and actual `.env` files are ignored by the service/backend gitignore rules. | `uv lock --check` with `UV_CACHE_DIR=ai-service/.uv-cache` and Python pytest (5) passed. `uv run --frozen -m tests.live_eval_origin_smoke` started local Express/FastAPI, obtained the exact token response on FastAPI, and used the official MCP SDK to initialize/list/call `search_restaurants` at the same FastAPI origin. Cleanup removed exactly 1 test-created eval user and no order/cart/confirmation. Regression tests verified forwarded profile fields, backend 429 status preservation, timeout handling, no POST retry and no echo of an extra token field. Public deployment remains unverified. | - |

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
| 2026-12-22 | T07 authenticated MCP client | Added a lifespan-owned reusable HTTPX connection pool, request-scoped bearer validation through Express `GET /api/auth/me`, a private `ContextVar` principal, structured auth/backend/timeout failures and bounded GET-only retries. No token or user ID is an MCP tool argument; no business tools were added. | `uv lock --check`; `ai-service: uv run --frozen pytest -q -p no:cacheprovider` passed 5 tests; `backend: npm test` passed. Real Express token from `POST /api/eval/token` authenticated SDK MCP initialization/list at `/mcp`, then exactly one eval account created by that check was deleted. A genuinely expired JWT was rejected by live Express auth and returned as MCP 401. | - |
| 2026-12-22 | T07 catalog MCP tools | Added typed `search_restaurants` and `get_menu` tools over the existing authenticated Express catalog APIs. Search supports name/city/cuisine/price band/rating/open status/distance/ETA/sort/pagination, with diet/allergen eligibility from the trusted Express profile. Menus support dietary/Jain/allergen and price/rating filters. Responses retain original IDs, prices and ETA while omitting descriptions and internal fields. | `uv lock --check`; `ai-service: uv run --frozen pytest -q -p no:cacheprovider` passed 5 tests; `backend: npm test` passed. Real MCP SDK tests discovered exactly two tools and executed both, including invalid ID/filter, empty result, backend error and injected description cases. Live eval-user tool calls verified combined filters, Jain+peanut restrictions and profile/city isolation; exactly two test-created eval accounts were removed. T07 remains IN PROGRESS. | - |
| 2026-12-22 | T07 cart and order preview tools | Added typed `add_to_cart`, `view_cart` and `preview_order`. Add reads the current owner cart version, sends one POST mutation with that version, and returns backend conflicts without retry. Cart and preview outputs retain canonical prices, quantities, totals, ETA and version; preview strips internal address identifiers and never places or approves an order. | `uv lock --check`; Python `pytest` passed 5 tests; `backend/npm test` passed. Real MCP SDK execution with five fresh eval profiles verified add/quantity checks, diet/allergen/closed/budget rejects, empty cart isolation, forced stale-version concurrency, and preview snapshot/approval fields. Cleanup removed 5 test users, 5 carts and 1 confirmation; no order created. T07 remains IN PROGRESS. | - |
