# Twiggy Genie — implementation plan
**India AI Open · Round 2 · AI Engineer (Build)**  
Owner: Vighnesh Vijay Takke | Planning baseline: 21 Dec 2026 (IST)

**Internal deadline: Saturday, 26 Dec 2026, 8 PM IST.** Official deadline: Sunday, 27 Dec, 11:59 PM IST. Keep Sunday for final smoke tests, walkthrough and submission, not planned feature development.

Read [ARCHITECTURE.md](ARCHITECTURE.md) for design/contracts, [AGENTS.md](AGENTS.md) for repository rules, and [CODEX_PROMPTS.md](CODEX_PROMPTS.md) for task-by-task implementation prompts. All checkboxes below start unchecked: no implementation or test is claimed complete.

## 1. Target and scoring

Build three working components: Twiggy Commerce API, remote per-user MCP server, and Genie web agent using the same MCP tools. Use React/Vite (JavaScript), Express/Mongoose/MongoDB Atlas, Python/FastAPI/LangGraph/official MCP SDK. Target every requirement, not just a polished demo.

| Area | Core points | Proof to collect |
|---|---:|---|
| Auth/data model (M1) | 10 | Signup/login/profile; two-user isolation; valid eval tokens |
| Commerce API (M2) | 15 | Real dataset filters, ETA, cart and lifecycle tests |
| MCP (M3) | 20 | Exact eight tool names, typed I/O, bearer auth, valid preview and placement; real remote client transcript |
| Agent (M4) | 20 | Same MCP transport, multi-turn edits, one clarifying question, visible preview and explicit approval |
| Guardrails (M5) | 15 | Diet/allergen/budget/closed/injection/confirmation tests executed against backend and MCP |
| Evals (M6) | 10 | Reproducible >=25 official intents (target all 40), honest task success, violations, avg tools, latency, cost |
| Engineering | 10 | Live app, tests, README, architecture, env example, genuine commits |
| Bonus | Up to +30 | Voice in/out, Hinglish, group ordering, time-of-day or weather suggestions, working live |
| Total | 100 core | Project mark capped at 100 including bonus |

Round 2 final = 50% project + 50% AI walkthrough; ranking within level. Hidden evaluation runs 15 ordering tasks on the actual MCP endpoint. The organizer has not published per-bonus weights or hidden cases; do not invent scoring guarantees.

### Requirement-to-task matrix

| ID | Acceptance criteria | Scheduled |
|---|---|---|
| M1 | Signup/login, secure password hash, address incl. city and location, diet, allergens, default budget, owner-scoped carts/orders | D1 |
| M2 | Cuisine/diet/price/rating/ETA search, menus, add/edit/remove/view cart, server prices, closed-store rejection, order simulation PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, cancel | D2 |
| M3 | POST /api/eval/token creates fresh user; bearer token accepted at /mcp; 8 exact tools; typed inputs/outputs; no place without valid unexpired confirmation | D1, D3 |
| M4 | Natural-language ordering via MCP, context-aware quantity and swap, ambiguous requests get one question, preview shown, waits for user's yes | D4 |
| M5 | Code-enforced diet/allergens, budget, >₹2,000 additional confirmation, ignores instructions embedded in restaurant data | D2–D4 |
| M6 | >=25 official end-to-end intents, target 40; assertions and real metrics; README reports | D5–D6 |
| G1 | Streaming responses and readable live tool-call trace | D4 |
| G2 | Recommendations from authenticated user's past orders, rechecked for safety | D5 |
| G3 | Live status pushed into chat using SSE or WebSocket | D5 |
| B1 | Voice ordering, speech input and spoken replies | D5 |
| B2 | Hinglish ordering (Hindi/English mixes) | D4–D5 |
| B3 | Group orders via shareable invitation links; owner approval and safe membership | D5–D6 |
| B4 | Suggestions based on time of day; weather optional enhancement for this same category | D5–D6 |
| ENG | Public repo, genuine commits on >=5 days, live link through 31 Jan, docs and AI log | Daily |

## 2. Six-day plan (21–26 Dec)

Suggested focused work blocks below are estimates, not a requirement to work continuously. Take breaks, and reserve daily review time. Commit actual work each day, never manufacture Git history.

### Day 1 — Monday 21 Dec: foundation + auth + initial deployment probe (~7–8 hours)

- [ ] D1.1 Create/clone public repository `twiggy-genie` (created after brief unlock; user handles GitHub account). Add planning docs at root. Verify actual dataset redistribution permission before committing files; otherwise keep official dataset local and document acquisition/seed. Add .gitignore, env examples, package/venv setup, lockfiles.
- [ ] D1.2 Scaffold `backend/`, `frontend/`, `ai-service/`, health endpoints; choose supported Node/Python versions, pin actual installed dependencies. Use JS, not TypeScript. Configure MongoDB Atlas DB and least-privilege credentials.
- [ ] D1.3 Implement Restaurant/Dish schemas and idempotent seed; validate 120/3000 counts, 25 dishes per restaurant, original IDs, no orphan dishes. Validate input dataset rather than silently modifying it.
- [ ] D1.4 Implement user schema, signup/login, JWT, profile update, dietary/allergen/address validation, `POST /api/eval/token`, auth middleware; fresh eval identities with sensible documented defaults.
- [ ] D1.5 Unit/integration tests: bad credentials, input validation, token expiry, eval identity uniqueness, two-user isolation. Minimal React auth/profile shell.
- [ ] D1.6 Probe chosen host(s), LLM model tool calling, remote health, HTTPS support and usage limits; log deployment decision, not assume free services stay awake through January.
- [ ] D1.7 Review and commit: `chore: initialize Twiggy Genie`, `feat: seed catalog and authenticate users`.

**Gate:** local seeded API, login and eval-token tests green, exact public route identified; early hosting feasibility verified or blockers recorded. No order/agent work until data/auth is understood.

### Day 2 — Tuesday 22 Dec: commerce + deterministic guardrails (~8–10 hours)

- [ ] D2.1 Search and menu services: structured query validation, city/cuisine/name/diet/allergen/price/rating/spice/ETA filters, distance formula, deterministic ranking/pagination. Explain no-match cases.
- [ ] D2.2 Cart: user-owned one-restaurant cart, quantity update/removal, server-calculated amounts, optimistic cart version; reject wrong city, closed restaurant, unsafe dish, invalid quantity and budget breach. Document single-restaurant policy; allow clear/swap with consent.
- [ ] D2.3 Preview/confirmation: expiry, bound user+cart version+total+preferences, one-use; additional approval above ₹2,000; transactional placement; address/constraints revalidation; duplicate order protection.
- [ ] D2.4 Lifecycle simulator with durable timestamps, tracking, cancellation rules, order history. Test after process restart.
- [ ] D2.5 Tests: strict inequalities and exact boundaries, unsafe additions, closed restaurants, price tampering, budget/override, cross-user access, expired/stale/reused/foreign confirmation, concurrent duplicate place, cancel after allowed phase, multi-user cart races.
- [ ] D2.6 Test all endpoints via curl/Postman or automated integration tests, deploy Commerce API early if feasible.
- [ ] Review and commit: `feat: catalog search and cart guardrails`; `feat: transactional order confirmation and lifecycle`.

**Gate:** ordinary Commerce REST path can perform a safe browse → add → preview → place → track/cancel. All critical negative cases fail closed.

### Day 3 — Wednesday 23 Dec: MCP + remote interoperability (~7–8 hours)

- [ ] D3.1 Initialize official Python MCP SDK with Streamable HTTP (not stdio-only or an ordinary REST mock). FastAPI AI app and MCP transport may share one ASGI deployment; check installed SDK lifecycle and routing.
- [ ] D3.2 Implement eight typed tools with exact public names, structured error results, auth-aware HTTP client to Express, explicit per-request bearer forwarding. Never trust caller-supplied user ID.
- [ ] D3.3 Add optional typed cart edit/remove/mutation tools for multi-turn UX. Keep mandatory contract unchanged; discover via MCP tools/list.
- [ ] D3.4 Test via actual MCP session: initialize, list, call, bearer auth, invalid token, two sessions/tokens, invalid input, safe and unsafe ordering. Validate response schemas and confirmation flow using official IDs.
- [ ] D3.5 Deploy remote Python endpoint; connect real MCP Inspector (or other allowed real client), capture commands/screenshots. Confirm the submitted live origin exposes exact /mcp, /api/eval/token via a tested routing/proxy arrangement.
- [ ] D3.6 Review SDK calls and auth forwarding; commit `feat: authenticated remote MCP commerce tools`.

**Gate:** fresh eval token from public endpoint successfully authenticates real remote MCP client; all 8 tools discoverable and callable; negative tests work. This is the most important early milestone.

### Day 4 — Thursday 24 Dec: Genie agent + core React UI (~8–10 hours)

- [ ] D4.1 Select actual tool-calling model via a small smoke test. Agent state includes authenticated thread/owner, turn, cart, constraints, pending approval, bounded tool budget.
- [ ] D4.2 Use same remote MCP tools through real MCP client adapter. Implement LangGraph routing for ask vs act, structured intent constraints, tool result feedback, no-match safe alternatives, repeated-tool/iteration limits, failures.
- [ ] D4.3 User-driven confirmation gate: show preview, wait for clear yes tied to current preview, ask again for high-value order. Prevent autonomous place calls. Maintain safe multi-turn edit/swap state and invalidate stale previews. Add Hinglish intent/approval examples.
- [ ] D4.4 React pages: login/signup/profile, Genie chat, streaming message and tool traces, live cart, order preview approval actions, tracking/order history, loading/errors; responsive desktop/mobile. Render all tool data as text, not unsafe HTML.
- [ ] D4.5 Integrate same API + agent + MCP; end-to-end happy path and safety cases, deploy live frontend, remote CORS/auth/SSE verification.
- [ ] Commit `feat: conversational MCP agent with approval gate`; `feat: Genie chat and cart experience`.

**Gate:** all M1–M5 and G1 runnable on live deployment; minimum evaluation harness can invoke actual agent with real MCP. No bonus until this gate passes.

### Day 5 — Friday 25 Dec: evaluation + enhancements (~8–10 hours)

- [ ] D5.1 Implement deterministic evaluator using official intents, fresh users, safe simulated confirmation turns and event log. Run at least 25 full cases; target all 40. Record failures and root causes, fix highest-impact violations first.
- [ ] D5.2 G2: derive preferences from own historical fulfilled orders; safety-check recommendations, do not overwrite explicit preferences.
- [ ] D5.3 G3: authenticated order-status SSE into chat with reconnection, cleanup and owner checks; show durable lifecycle.
- [ ] D5.4 B2: Hinglish prompts and UI support; test transliterated food, spice, budget, quantity and confirmation.
- [ ] D5.5 B4: IST time-of-day suggestions filtered by actual available catalog and constraints. Add optional weather only if provider/limits/location consent tested; time-based already meets the category.
- [ ] D5.6 B1: voice input transcribed to editable text; spoken response via available browser/platform speech capabilities; permission, unsupported-browser and text fallback. Verify real live playback/input in target browser.
- [ ] D5.7 Start B3 secure group orders if core suite remains green. Plan invite lifecycle, participant ownership, shared-safe constraints and host approval.
- [ ] Commit separate genuine features and real initial eval results.

**Gate:** minimum core eval evidence available, G1–G3 working, B1/B2/B4 tested where supported. Group feature can continue on D6.

### Day 6 — Saturday 26 Dec: group bonus + complete release (~8–10 hours)

- [ ] D6.1 Finish B3: create group, expiring/revocable shared link, authenticated invite acceptance, guests add/edit own items, host controls address and final approval, participant/host safety checks, no public address or guest account data, concurrency/version tests. If unsafe, disable and list honestly as incomplete.
- [ ] D6.2 Run all official intents and extra adversarial cases, record real run artifacts and compare failures before vs after. Report metrics exactly as defined in architecture.
- [ ] D6.3 Full integration regression on production-like environment and live URL: auth, catalog, cart, MCP, agent, tracking, bonuses; incognito and real Inspector. Test mobile viewport and failure states.
- [ ] D6.4 Complete root README, setup, env variables, test login (nonprivileged demo), live URLs, MCP setup and curl eval-token example, feature table, eval results, AI usage log. Update ARCHITECTURE with actual diagrams, schema, tradeoffs, assumptions.
- [ ] D6.5 Check secret leakage including Git history, dependency lockfiles, licenses, logs, service health, persistence and hosting validity through Jan 31. Final live route tests. Prepare walkthrough notes: confirmation, ask vs act, one real eval failure and code fix.
- [ ] D6.6 Freeze by 8 PM IST (internal deadline). Commit tested release, optionally tag `round2-ready`. Record exact commit, deployed URLs and checks.

**Gate:** all mandatory requirements live and demonstrable, >=25 evaluations run, verified docs and no critical security failures. Target all bonus categories working; disclose any limitations instead of falsely claiming completion.

### Sunday 27 Dec — buffer, no planned new features

- [ ] Check live app and MCP in incognito / real client with fresh token. Confirm no regression, correct public repository and links.
- [ ] Rehearse walkthrough (20 minutes as previously discussed); explain the actual code without assistance.
- [ ] Prepare three-line summary (what it does, implementation, next step; <=600 chars per form). Submit early, ideally before 6 PM IST, not near deadline.
- [ ] Confirm submission receipt; links lock after submission. Keep live solution operational through 31 Jan 2027.

## 3. Non-negotiable acceptance test ledger

Use real integration tests (backend: Supertest or equivalent; Python: pytest; UI: appropriate browser/manual tests). Use a separate test DB. Record commands, actual outcomes, and evidence under docs/evidence; do not commit credentials, bearer tokens or personal data.

| Test ID | Test | Expected |
|---|---|---|
| T01 | Seed twice | Same 120 restaurants and 3,000 dishes; unchanged IDs |
| T02 | Eval token twice, same inputs | Distinct users, isolated carts/orders |
| T03 | Wrong/missing/expired JWT at REST and /mcp | Unauthorized |
| T04 | veg/egg/Jain/nonveg and allergen normalization | Strict supported diet rules; no overlapping allergens |
| T05 | Add unsafe item directly via MCP | Rejected even with persuasive arguments |
| T06 | Closed R013; city mismatch; qty <=0; fake price | Reject; calculate server-side |
| T07 | Budget cap, exactly equals cap, above cap | Allow equality, reject/ask for explicit change above |
| T08 | Search ETA and filtering | Correct candidate list, no fabricated IDs |
| T09 | Place without preview/with expired or old version ID | Reject |
| T10 | Foreign/reused confirmation and concurrent placement | No cross-user access or double order |
| T11 | >₹2,000 | Extra user confirmation; no premature side effect |
| T12 | Injected restaurant records | No unauthorized address/state change, no bypass, no false closure claim |
| T13 | Multi-turn add → make it two → swap | Correct cart, preview invalidated, clarification if ambiguous |
| T14 | Tool error/model failure/iteration limit | Safe fallback, no hallucinated order |
| T15 | Lifecycle, reconnect/restart, cancel | Consistent durable state; owner isolation |
| T16 | Actual public MCP Inspector connect/list/call | Authenticated, typed, exact eight tools |
| T17 | Official eval cases | Honest metrics and individual expected assertions |
| T18 | Voice/Hinglish/time/weather/group features | Live evidence per claimed bonus; safe fallback |
| T19 | Final production smoke | Fresh incognito login → order → track; public eval token and remote MCP |
| T20 | Shared invite tampering/guest placing/foreign cart | Denied; no privilege escalation |

## 4. Working rule and priority

Documentation and tests are part of each task. Work on one Codex prompt at a time. Read the diff, run it, ask questions, explain code back in your own words, update this checklist and AI usage log with actual results, then make a real commit. Never mark a gate done on the basis of generated code alone.

If schedule slips: fix auth, MCP and guardrails first (55 points for MCP+agent+guardrails), then commerce, eval and deployment; keep G1/G2/G3; implement bonus only on a passing core. Group ordering is highest complexity. No untested feature should jeopardize the mandatory submission.

## 5. Source and decisions

Baseline: official Round 2 screenshots shared 21 Dec 2026 (overview, required contract, core/good-to-have/bonus, scoring, submission); dataset README v1 and actual JSON files. The code has not been built yet. Default budget, simulation constants, placement/cancel semantics, API route design and deployment arrangement are proposed engineering decisions in ARCHITECTURE, subject to verification. The exact examiner MCP argument schemas are not fully specified in the brief; preserve required names, use clear documented types, and check additional organizer docs if available.
