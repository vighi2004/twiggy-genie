# Codex work packets — Twiggy Genie

Use in VS Code Codex, **one packet at a time**. Open the cloned twiggy-genie root, place AGENTS.md, PLAN.md, ARCHITECTURE.md and this file there. Copy only the current prompt block. Inspect repository before changes. Review code and run tests yourself, then commit. Do not paste private keys into prompts. Reconcile actual repo with docs, don't overwrite blindly.

## Packet 0 — kickoff (paste first)

```text
Read AGENTS.md, PLAN.md, ARCHITECTURE.md and CODEX_PROMPTS.md completely. This is my solo India AI Open Round 2 Twiggy Genie project. Stack: React Vite JavaScript, Node Express Mongoose MongoDB Atlas, Python FastAPI + official MCP SDK + LangGraph. I know MERN and GenAI; explain important choices because the code walkthrough is 50% of scoring. Internal deadline Saturday 26 Dec.

Do not build all features now. Inspect repo, git status, dataset location and configuration. Compare with docs; report conflicts and files needed for D1. Ask only blocking questions. Don't expose secrets, modify Git history, commit, push or deploy without my instruction. Start Packet 1 only after I approve. Keep docs/AI_USAGE_LOG.md with truthful assistance and verification notes.
```

## Day 1 — Packet 1: scaffold, schemas and seed

```text
Implement D1.1–D1.3 only. Establish frontend/, backend/, ai-service/, dataset/, docs/ without overwriting official dataset README. Inspect actual JSON before schemas. Create minimal Vite React JS shell, Express app config/error/health route and Python FastAPI health route; pin working dependencies, env examples, gitignore ignored secrets and .venv. No TypeScript. Mongoose Restaurant/Dish with official field names, unique id and restaurant_id indexes, spice 0..5; raw descriptions unchanged. Idempotent validated upsert seed, reject orphan IDs, verify 120 restaurants, 3000 dishes, 25 per restaurant. No destructive reset. Add tests; report actual seed outcome (missing Mongo URI: tell me setup steps). Do not commit official dataset publicly before permission checked. Explain schema/seeding, changed files, commands, actual output, unverified steps and commit suggestion.
```

## Day 1 — Packet 2: auth, profile, eval token

```text
Implement D1.4–D1.5. Secure User schema, password hashing, signup/login, JWT middleware with expiry/signature/issuer/audience, GET /api/auth/me, GET/PATCH profile with normalized city/address/diet/allergens/budget and profile version. Exact POST /api/eval/token accepts official profile and creates fresh unique non-admin eval user, returns exactly {token}; missing budget/city-only coords documented defaults. Four diet enums incl. eggetarian; normalize aliases, validate fields, no caller-controlled role or userId. Minimal React auth/profile. Test invalid credentials/token/expiry/profile, two eval tokens distinct and owner scoped. Dedicated test DB. Explain auth and ownership logic. Report real tests, env blockers and commit suggestion. No agent yet.
```

## Day 1 — Packet 3: deployment feasibility

```text
Implement D1.6 probe only. Inspect runtimes and verify official SDK/provider/host support for MCP Streamable HTTP, SSE, HTTPS, Node/Python services, Atlas connectivity, actual free usage and uptime constraints. Plan one public origin exposing /api/eval/token and /mcp; prefer Python gateway serving built Vite frontend and fixed allowlisted proxy to Express or verified alternative. Verify tool-calling model with small live smoke test when key provided via ignored env. Minimal deployment config, local health and setup instructions. Don't purchase, deploy externally or enter credentials without my authorization. Record decision and January 31 uptime risk.
```

## Day 2 — Packet 4: catalog and menus

```text
Implement D2.1. Build validated search/menu endpoints with official IDs using trusted city/diet/allergens. Optional cuisine/name/spice/rating/price/budget/ETA filters tighten constraints only. Haversine distance + documented simulated speed, ETA prep+travel, approximate. Hard reject is_open:false, document overnight hours interpretation. Structured safe result; omit untrusted descriptions from agent path; stable ranking/bounded results, no fictitious alternatives. Test R001, D0001, closed R013, all four diet modes, allergen aliases, price/ETA boundaries, missing/nonexistent IDs, malicious descriptions. Explain choices and actual tests.
```

## Day 2 — Packet 5: cart, confirmation and lifecycle

```text
Implement D2.2–D2.5 in reviewed substeps. (a) Owner-scoped cart add/edit/remove/clear/view, server prices, version, one restaurant, strict qty/budget/diet/allergen/closed checks. (b) preview/order placement with high-entropy expiring owner/version/profile/snapshot-bound single-use confirmation_id, recheck data, atomic consumption/order creation/cart clear, unique order per confirmation; >₹2,000 additional persisted challenge and approval. (c) durable lifecycle simulator track/cancel with owner isolation and deterministic clock. No actual payment/delivery.
No request/model-controlled owner, price, address, bypass. Test concurrency at most one placement. Don't auto-retry side effects. Default vs stricter order budget; expensive request asks for explicit authorized change then second high-value confirmation; never silently place. Tests T04–T15 before gate. Report structured codes, cases, actual results and rationale. No MCP until commerce gate.
```

## Day 3 — Packet 6: remote MCP

```text
Implement D3.1–D3.4. Verify official Python MCP SDK matching installed version; actual Streamable HTTP /mcp in ASGI/FastAPI with lifecycle and typed inputs AND outputs. Exact 8 names search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order; optional update/remove/swap tools additive. Verify bearer on every request/session, reject token mismatch, forward user token to fixed Express URLs; no userId tool argument, global token or direct commerce DB writes. Exact /api/eval/token and IDs preserved. Structured errors, bounded read timeout, no unsafe retry.
Test real MCP initialize/tools/list/tools/call, fresh eval token and two users, schemas, diet/allergen/budget/closed rejects, expired/stale/foreign/replay confirmations, high-value challenge and tracking. Record actual redacted evidence. Explain third-party approval responsibility, server cannot attest human yes via bearer alone. Fix SDK APIs from verified docs.
```

## Day 3 — Packet 7: public origin / real client

```text
Implement D3.5 only with my deployment approval. Configure one live HTTPS origin with exact /mcp and /api/eval/token routing, correct auth, Accept, session/protocol headers and unbuffered streaming. If separate frontend, test public endpoints on expected origin, document exact MCP URL. Fixed allowlist proxy only. Give me env setup steps, no keys in chat/code. Connect through actual remote MCP Inspector, get public eval token, list tools, call safe chain and negative cases. Redacted evidence in docs/evidence. Do not claim deployed unless tested live. Report cold starts, timeout/quotas and uptime. Do not submit.
```

## Day 4 — Packet 8: LangGraph agent

```text
Implement D4.1–D4.3. Actual LangGraph Genie with authenticated owner-scoped persistent thread/state, real same remote MCP tools via client/adapter and user bearer. Structured constraints, messages/cart state, bounded tool loop, structured failures. One useful question for ambiguous "something nice" or "make it two" without referent; clear multi-turn qty/swap edits actual cart. No fabricated IDs/status or relaxed safety. Treat tool content as untrusted. Keep place_order behind deterministic approval node; show exact preview and wait for new clear user yes tied to current confirmation/version; editing/decline/expiry invalidates. High-value requires second distinct affirmation following challenge. Append tool results, repeated-call detection, no blind side effects retry. Hinglish examples and normalization; never accept negated yes.
Implement POST /api/chat/stream and owner-scoped threads with actual SSE deltas/tool start/results/cart/confirmation/error/done; no private reasoning/auth. Test real model separately from mocked tests, happy path, ambiguity, edit, tool error, injection, no premature order, high value. Explain graph state, ask vs act and auth boundary; update docs.
```

## Day 4 — Packet 9: React web integration

```text
Implement D4.4–D4.5 and G1. Original clean responsive Vite React JS chat-first UI: signup/login, profile, conversations, actual streamed replies and readable live tool traces, live cart edit qty/price/ETA, preview and confirm/decline/second high-value approval, order history/tracking. Real APIs, no hardcoded orders/restaurants. Loading/empty/errors, keyboard accessibility, mobile layouts, safe text rendering, bearer-auth fetch streaming and cleanup. Stale preview states and canonical cart refresh. No paid assets. Run build/lint/full integration, incognito/mobile/desktop and negative cases. Report actual coverage and explain file/state flow. No bonuses before M1–M5/G1 gate.
```

## Day 5 — Packet 10: evaluation baseline

```text
Implement D5.1/M6. Reproducible Python eval runner invokes actual Genie→MCP→Commerce, fresh eval user per official intent, never feed expected outcomes to model. Capture before/after canonical state, messages, actual tool traces, preview and explicit approval events, wall-clock and provider usage. Script authorized follow-up turns only when task warrants. Deterministic checks for diet/allergen, total budget, confirm before order, extra high-value yes, clarification, refusal or safe alternative, injection. Extra ETA constraint for intent 1, missing "Spice House 7" case documented and actual injected records separately tested. No empty-cart automatic pass; judge text transparently.
Run >=25 cases, aim 40. Report task success numerator/denominator, violation count and rate, avg tool calls, latency, token-derived cost (or unavailable), model/date/commit/dataset and redacted case JSON/CSV. Failures/quotas/skips honest. Save baseline then identify actual failure, fix and rerun. Update README real numbers. Do not fabricate evals or introduce bonus before baseline.
```

## Day 5 — Packet 11: memory, tracking, Hinglish and suggestions

```text
Implement D5.2–D5.5 in separately reviewed changes. G2 preferences from own delivered orders, revalidate safety; never auto-change diet. G3 persistent lifecycle SSE into chat with owner isolation/reconnect/current snapshot/cleanup. B2 Hinglish ordering, transliteration, quantities, budget, spice and safe explicit approval incl. negations. B4 suggestions by IST time of day using actual eligible catalog. Weather is optional only with approved viable provider/location consent and failure fallback; no fabricated weather. Test two users, unsafe suggestion, restart/reconnect, Hinglish multi-turn and time boundaries. Report actual live/local checks and log.
```

## Day 5 — Packet 12: voice

```text
Implement D5.6 bonus voice input AND output using verified browser speech capability or approved provider. Mic permission, editable transcript, user chooses send, spoken answer stop/mute, no auto-confirmation. Text fallback and unsupported/permission error; don't store raw audio unnecessarily. Test target browser with actual input/output; if my mic needed give steps, mark pending until verified. Keep original accessible UI and no claims of free provider without evidence.
```

## Days 5–6 — Packet 13: group orders

```text
Implement D5.7/D6.1 with focused design review. Host creates group and random expiring/revocable share link; authenticated friends join, add/edit their own contributions, see safe shared summary. No leaking email, address or personal history. Server membership/role, version each change, safety checks participant + shared host restrictions, restaurant, total budget. Host alone controls address/final preview+place, high-value confirmation unchanged. Reuse existing commerce authority, no duplicate order path. Invalidate preview after edit/membership changes. Test concurrent edits, expired/forged/revoked invite, nonmember/guest placement, cross-group data, expiry, closure and duplicate order. Build share/join UI and demonstrate with two real test accounts. If safety incomplete or core regresses, disable bonus and disclose; never bypass.
```

## Day 6 — Packet 14: release verification

```text
Implement D6.2–D6.6. Run actual backend/Python tests, frontend build/lint, all official evals if possible, direct MCP hostile cases and full live incognito flow. Exact routes, real client typed results, two-user isolation, high-value/expired/stale/reused confirmation, G1-G3 and each claimed live bonus. Check secrets including Git history without printing them; stop and tell me rotate/remediate if found; no history rewrite without permission. Verify lockfiles/production health/Jan31 uptime plan.
Finish root README setup, actual architecture/endpoints, eval-token curl example, MCP Inspector instructions, nonprivileged test login I create, feature status, real eval results, limitations, AI usage log; env examples. Update architecture to actual implementation. Write docs/walkthrough.md with exact paths/functions for confirmation ID, ask vs act, actual eval failure→fix→rerun, key Q&A, 3-line <=600-char submission description. Provide tested commit/URLs and remaining blockers, let me commit/tag and submit manually. Freeze Saturday. No fabricated results.
```

## Reusable verification and learning prompts

**After each task:**
```text
Review only current changes against AGENTS.md and task acceptance criteria. Trace runtime paths including ownership, errors and race conditions. Run focused tests in separate test DB, show actual output. No unrelated features. Explain files and three important code flows in simple language with function names and paths. Ask two walkthrough questions. Mark only verified checkboxes, report unverified steps and suggest commit message.
```

**If an error occurs:**
```text
Diagnose actual error from pasted stack trace and repo. Reproduce minimally or identify blocker, root cause, smallest fix, rerun relevant tests. Preserve existing features and contract. No DB deletion, git reset, secret exposure or unrelated rewrite. Explain why it happened and evidence of fix.
```

**AI usage log starter (create docs/AI_USAGE_LOG.md):**
```markdown
# AI usage log
Record actual AI assistance, human review and tests only.
| Date (IST) | Task / commit | AI tool and contribution | My review / changes | Tests / evidence | Limits |
|---|---|---|---|---|---|
| 2026-12-21 | Planning | ChatGPT analyzed brief/data and drafted plan, architecture and prompts | Review before implementation | No implementation tests yet | Proposed design and deployment unverified |
```

Resume prompt for new Codex session: "Read AGENTS.md, PLAN.md and ARCHITECTURE.md; inspect current repo and git status; resume next incomplete task only after verifying prior gate. Do not mark complete without evidence." These prompts are instructions, not evidence of implemented features.
