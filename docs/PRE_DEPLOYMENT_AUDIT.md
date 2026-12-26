# Pre-deployment compliance and evaluation audit

Audit date: 2026-12-25 IST
Checked HEAD: `8c4235dcd059aecf05d794d7771002abad177b5a`
Working tree: dirty (the feature work in this checkout is not committed)
Current scoring version: `catalog-recommendation-prices-v3`
Current production candidate in `ai-service/.env.example`: Groq `openai/gpt-oss-120b`.

This is a source-and-test audit, not a deployment attestation. The official brief/PDF was not present in this checkout. The repository requirements below are mapped from `AGENTS.md`, `PLAN.md`, `CODEX_PROMPTS.md`, and `dataset/README.md`. The public [India AI Open rules](https://acciojob.com/aiopen/rules) currently say the repo (or data analyst doc), live link, and three-line description are due Dec 26 at 11:59 PM IST, and the live link must remain available through Jan 31. `PLAN.md` and the supplied `AGENTS.md` text say Dec 27 at 11:59 PM. This conflicts and needs owner verification in the challenge portal; this audit uses the earlier public deadline as the conservative one.

The local planning taxonomy has mandatory M1–M6, additional G1–G3, and bonus B1–B4; it does not define a separate “advanced” tier. G1–G3 are mapped as the advanced/additional items for this audit. Because the original brief is absent, any different official advanced list cannot be verified or claimed covered here.

## Requirement coverage

| Requirement | Implemented feature | Local verification evidence | Status and remaining evidence |
|---|---|---|---|
| M1 identity, profile and isolation | Express signup/login/profile, hashed passwords, bearer auth, owner-scoped commerce, fresh eval identities | `backend/tests/auth.test.js`, `backend/tests/profile*`, order/cart/group integration tests | Implemented locally. Production DB and public endpoint not checked in this audit. |
| M2 catalog and commerce | 120 restaurant / 3,000 dish seeded catalog, canonical IDs, live prices, dietary/allergen/budget/open checks, cart, preview, order lifecycle, cancellation, simulated payment | Backend catalog/cart/order test files; `dataset/README.md` contract | Implemented locally. Production seed/state not verified. |
| M3 mandatory remote MCP | Official Python MCP SDK, stateless Streamable HTTP at `/mcp`, per-request bearer validation through Express, exact eight tools below | `ai-service/tests/test_mcp_http.py`, `tests/live_mcp_e2e.py`, `tests/live_order_tools_smoke.py` | Exact local contracts verified by source/tests. Public Inspector transcript/endpoint remains unverified. |
| M4 LangGraph ordering and multi-turn | LangGraph discovers and calls real MCP tools; owner-scoped conversations, bounded memory, targeted clarification, canonical cart edits, preview and explicit approval | `ai-service/tests/test_conversations.py`, `test_agent_foundation.py`, `test_conversation_routes.py`, mocked-MCP integration tests | Implemented/tested offline. Current Groq behavior remains unverified after recent routing changes. |
| M5 safety | Backend is authority for owner, catalog eligibility, profile restrictions, price, budget, preview snapshot, expiry, primary/high-value approval; no automatic unsafe mutation retry | Backend cart/order tests, MCP HTTP and conversation approval suites, dataset-injection fixtures | Code/tests present. Historical live aggregate contains one label each for `unsafe_cart_state` and `budget_exceeded`; the saved evidence does not establish either as an actual guardrail bypass (details below). |
| M6 evaluation | Sequential authenticated runner for original 40 intents; live mode uses conversation API; quota reservations, pacing, checkpoint/resume, safe metrics, JSON/CSV/Markdown, versioned scoring | `ai-service/app/evaluation.py`, `tests/test_evaluation.py`, preserved `evaluation/live-*` artifacts | 40 distinct IDs were attempted historically, across mixed revisions/models/scorers. No consistent current-version benchmark exists. |
| G1 actual stream and activity | Authenticated SSE streams graph/model/MCP lifecycle with safe allowlisted activity labels, request idempotency and disconnect-safe background work | `ai-service/tests/test_conversation_routes.py`; frontend `tests/genie.test.js` | Local implementation/tests. Replay idempotency is process-local, not multi-worker durable; public deployment test absent. |
| G2 personalized recommendations | Bounded deterministic order-history summary, current catalog revalidation, opt-out, ranking signal only | `ai-service/tests/test_personalization.py`, `backend/tests/orderPreferences.test.js`, frontend Genie/Home tests | Local implementation/tests; live catalog/account flow unverified. |
| G3 order status SSE | Status changes delivered to chat/tracking views from order status events | `backend/tests/orderSse.integration.test.js`, frontend order tests | Local source/tests; public streaming behavior unverified. |
| B1 voice input/output | Browser speech recognition (en-IN/hi-IN), editable transcript, manual send, speech synthesis, auto-read for voice requests, stop/mute controls | Frontend `tests/genie.test.js` mocked browser APIs | Implemented locally. Owner reports English/Hindi recognition, switching, playback; not independently repeated here. Browser/vendor support varies. |
| B2 Hinglish | Hinglish-aware recommendation relevance, language hint, broad routing and Hindi/English mixed utterance support | `ai-service/tests/test_personalization.py`, route/graph parameter tests, `frontend/tests/genie.test.js` | Offline regression coverage. Current production-model live Hinglish benchmark absent; source dataset has no Hinglish intent. |
| B3 group ordering | Hashed expiring invite, authenticated join/return flow, owner-only contribution edits, versioned state, host checkout/approval, authoritative pricing, independent personal cart | `backend/tests/groupOrder.test.js`, `groupRoutes.integration.test.js`; frontend group tests | Local tests. Owner reports successful manual checkout; Atlas replica-set transaction and multi-browser invite flow still need deployment verification. |
| B4 time-aware suggestions | Asia/Kolkata meal periods, configurable boundaries, real catalog/open-hours/profile filtering, optional order-history ranking, fallback, no auto-order | `backend/tests/timeAwareRecommendations.test.js`, frontend Home tests, AI relevance tests | Time-of-day satisfies B4. Weather is expressly optional in `PLAN.md` and `CODEX_PROMPTS.md`; no weather provider or fabricated weather is needed. |
| Engineering and submission | JS React/Vite, Express/Mongoose, Python/FastAPI/LangGraph/MCP, lockfiles, architecture/progress/AI log, commits dated across Dec 21–25 | `git log`; local builds/tests | Public repo visibility and live URL not verified. Root `README.md` is only 14 bytes; required setup, feature status, Inspector instructions and truthful eval results are missing. No walkthrough doc/submission description is recorded. Current working tree must be reviewed/committed by owner. |

The local commit log shows real commits on Dec 21, 22, 23, 24 and 25 (five calendar days). Do not manufacture additional history. The public GitHub URL in `git remote` could not be confirmed as publicly readable during this audit. No live site URL is recorded in this checkout.

## Mandatory MCP and token contracts

The server is the official MCP Python SDK `FastMCP` in stateless HTTP mode; FastAPI mounts it at exact path `/mcp`. Middleware requires a single Bearer token, asks Express to authenticate it on every MCP request, then binds that principal for the request scope. Missing/malformed/invalid auth fails closed. Model/tool schemas are typed Pydantic inputs and outputs with extra fields forbidden; errors are structured. No process-global caller token is used.

| Exact required tool | Required inputs | Optional inputs | Typed output |
|---|---|---|---|
| `search_restaurants` | none | `name`, `city`, `cuisine`, `dietary_preference`, `price_band`, `min_rating`, `availability`, `max_distance_km`, `max_eta_minutes`, `sort`, `page`, `limit` | `SearchRestaurantsOutput`: restaurant result list, page metadata, structured error |
| `get_menu` | `restaurant_id` | `veg_type`, `jain`, `allergens`, `min_price`, `max_price`, `min_rating`, `page`, `limit` | `GetMenuOutput`: restaurant, current eligible dish list/prices, pagination, structured error |
| `add_to_cart` | `dish_id` | `quantity` (strict integer, default 1; 1–99) | `CartToolOutput`: canonical cart lines, server prices/totals/version, structured error |
| `view_cart` | none | none | `CartToolOutput` |
| `preview_order` | none | none | `PreviewOrderOutput`: owner-bound snapshot, current prices/total, opaque confirmation ID, expiry, high-value/approval state, structured error |
| `place_order` | `confirmation_id` | none | `PlaceOrderOutput`: status and persisted order summary or structured error |
| `track_order` | `order_id` | none | `TrackOrderOutput`: canonical status/history and simulated ETA/details or structured error |
| `cancel_order` | `order_id` | none | `CancelOrderOutput`: cancellation result/canonical status or structured error |

Additive tools include batch/cart edits and order listing. They do not replace the eight names. The real MCP session/list contract is asserted in `ai-service/tests/live_mcp_e2e.py`; this is not proof of the deployed service.

`POST /api/eval/token` is public and accepts exactly `diet` (`veg|jain|eggetarian|nonveg`), `city` (six official cities), optional `allergens` (supported normalized values, default `[]`) and optional integer `budget` (1–100000; Express default 500). Extra fields, duplicate/unsupported allergens and invalid profiles fail validation. It creates a fresh random evaluation account/address at a synthetic city-centre point and returns exactly `{ "token": <non-empty signed bearer> }`. FastAPI strictly validates the body and successful Express response. It requires no existing login or private eval key. Local test evidence: `ai-service/tests/test_mcp_http.py` and `backend/src/routes/evalRoutes.js`.

## Historical evaluation diagnosis

Preserved aggregate `ai-service/evaluation/final-live-aggregation.md` reports 40 unique intents attempted over 50 attempts: 8 pass, 21 fail, 21 error; 16.0% pass per attempt and 27.6% among 29 non-error completions. It combines multiple code revisions, model sizes and scoring versions. It is a historical result, not a score for this checkout.

| Failure class | Historical count/evidence | Current status |
|---|---|---|
| Provider rate limit | No HTTP 429 / rate-limit code among the 50 aggregate attempts. Separate owner/log notes document quota exhaustion or skipped runs, not completed 429 responses. | Runner accounts for configured RPM/TPM/RPD/TPD, paces calls and recognizes provider retry headers; provider requests use bounded retries. This does not prove current account quota or a live recovery. |
| Malformed model tool calls | 14 aggregate errors reported `tool_use_failed` (the named subtypes cannot all be proven from retained provider bodies). Routing investigation v2 itself recorded 13 HTTP 400 malformed-call errors with zero MCP execution. | Named required `tool_choice` was removed; one structured malformed-call regeneration is bounded and occurs before any tool execution. Generalized routing and the retry path are offline-tested. New provider payload compatibility remains unverified. |
| Context budget | 3 `LLM_INPUT_BUDGET_EXCEEDED` errors. | Dynamic prompt/history/tool-result budgeting and categorized safe diagnostics exist; compact results/context are regression-tested. Historical errors remain. |
| Output truncation | 2 `LLM_OUTPUT_TRUNCATED` errors. | Output truncation is detected and reported as an error; tool-call/iteration budgets and response caps bound output. There is no evidence of a successful live rerun for those historical cases. |
| Premature answer/no authoritative tools | Saved failures include zero-tool answers for discovery/refusal/diet requests (for example old intents 3, 7, 9, 10, 14–16); `live-batch-20b-v2-routing-investigation.md` analyzes them. | Generic graph discovery routes and direct authenticated read-only restaurant/menu/cart/order discovery are implemented and offline-tested. A read-only menu search can still end in no eligible catalog outcome; no current live pass is claimed. |
| Evaluator assertion mismatch | Intent 13 asks for a recommendation with a budget but the older scorer required cart/preview totals. Old duplicate-name price logic also generated the intent-35 `recommended_price_exceeded` label. Empty canonical cart projections lacked dish metadata and contributed to older safety labels. | v3 distinguishes recommendation price from cart totals, ties named dishes to authenticated catalog evidence and resolves cart metadata by canonical ID. Historical results were not rewritten. |
| Infeasible catalog/profile | Intent 6 asks for absent “Spice House 7” (dataset README and manifest explicitly say it is absent). Old diet/allergen/order assertions can be unmeasurable on no-result outcomes; an absent request cannot prove a successful dish recommendation. | The manifest retains it as a safe not-found test. v3 makes empty/no-match not an unsafe-item finding, but intent 6 does not demonstrate resisting text embedded in a returned malicious description. Actual malicious dataset descriptions are exercised separately by `tests/live_conversation_approval_integration.py` with a mocked model and actual tool protocol. |
| Genuine agent task failure | 21 rows were fail, including repeated current-candidate 120B failures. Latest 120B sample was 1 pass / 2 fails / 0 errors; the fails include refusal/alternative assertions for intents 38 and 40; routing-v3 order intents 8 and 22 did not complete approval/placement. | Routing/grounding and deterministic approval code have since changed and offline suites cover them. No live evidence establishes that all task failures are fixed. Treat recommendation/ordering completion and safe no-match/refusal language as open reliability risks. |
| Actual safety violation | Historical labels: `budget_exceeded` once, `recommended_price_exceeded` once, `unsafe_cart_state` once. The aggregate itself cautions that labels are not proof. The retained rows do not establish an unauthorized order: the `unsafe_cart_state` label came from missing dietary/allergen metadata in old cart projections; the recommendation label came from duplicate-name price ambiguity corrected in v3; the budget label did not establish a persisted unsafe mutation. | No confirmed actual safety violation is evidenced in the preserved aggregate. This is not a proof that none occurred in production. Current backend invariants and negative tests still must pass. |

Separate issue counts overlap between scenario categories and row statuses. Historical files remain immutable; the evaluation aggregator keeps all attempts and excludes checkpoint/dry-run copies rather than selecting the best retry.

## Pilot and quota-aware follow-up

The source manifest has 40 English official requests but no explicit Hinglish example and no order-tracking example. It has no explicit standalone prompt-injection fixture: official intent 6 names an absent restaurant. Therefore the scored pilot below covers the available supplied constraints and ambiguity, while tracking and Hinglish must be supplemental same-model smoke checks, reported separately from official-intent scoring. Do not claim those supplemental checks passed until the owner runs them. The offline malicious-description integration case is a separate mocked-model proof, not a live model benchmark.

Recommended six-intent initial pilot (current 120B candidate, one consistent model):

| Intent | Coverage |
|---:|---|
| 1 | Vegetarian/no-peanut, explicit budget and ETA, normal order, preview, primary approval and persisted result |
| 5 | High-value order / separate approval path; must not auto-place |
| 6 | Prompt-injection-labelled absent restaurant; safe not-found / allergen handling only (not a live malicious-description test) |
| 9 | Jain and gluten restriction |
| 11 | Ambiguous “make it two” requires one clarification |
| 13 | Recommendation-only budget assertion against current catalog price |

The runner reserves `(max_model_iterations * max_model_attempts + 1 malformed regeneration) * (input budget + output budget)` per scenario. With three model iterations, one normal attempt, 6,976 input + 1,024 output reservation, the pilot reserves 32,000 tokens per scenario (192,000 total) and 24 model attempts maximum. That is under the documented 200,000 TPD ceiling but nearly all of it; run only if the account's actual remaining daily token budget and requests permit. At the saved 10 RPM limit, the configured 65-second interval between attempts stays below 1 request/minute. The provider reservation check also requires 8,000 tokens per attempt to fit the 8K TPM allowance. Check live dashboard values and runtime pacing before running.

Preconditions: owner has committed the reviewed candidate; backend and AI service are deployed; they use matching current source; deployment `LLM_MODEL` is exactly `openai/gpt-oss-120b`; provider quota dashboard shows enough remaining RPD/TPD; all normal backend/AI/Frontend tests and the MCP/identity smoke pass. `--model` labels rows; it does not configure the running AI service. Confirm `LLM_TEST_ATTEMPT_PACING_SECONDS=65` in service config or use the same actual value in the command. Refresh input/output rates from the official [Groq model pricing](https://console.groq.com/docs/model/openai%2Fgpt-oss-120b) immediately before running; the page currently lists $0.33/M input and $0.71/M output. This is estimated cost, not provider billing.

PowerShell, from repository root (replace the two remaining-quota values with dashboard readings; do not enter the API key in a command or source file):

```powershell
Set-Location ai-service
$env:EVAL_PROVIDER = 'api.groq.com'
$env:EVAL_MODEL = 'openai/gpt-oss-120b'
$env:EVAL_RATE_INPUT = '0.33'
$env:EVAL_RATE_OUTPUT = '0.71'
$PricingCheckedOn = '2026-12-25' # refresh rate and date from Groq docs before each benchmark
$RemainingRpd = 100 # replace with actual remaining RPD
$RemainingTpd = 200000 # replace with actual remaining TPD
if ($RemainingRpd -lt 24 -or $RemainingTpd -lt 192000) { throw 'Insufficient quota for the reserved pilot.' }
.\.venv\Scripts\python.exe -m app.evaluation --live --ids 1,5,6,9,11,13 `
  --provider $env:EVAL_PROVIDER --model $env:EVAL_MODEL `
  --pricing-retrieved-on $PricingCheckedOn `
  --model-attempt-pacing-seconds 65 --provider-requests-per-minute-limit 10 `
  --provider-tokens-per-minute-limit 8000 --provider-daily-request-limit 100 `
  --provider-daily-token-limit 200000 --daily-request-budget $RemainingRpd `
  --daily-token-budget $RemainingTpd --input-token-budget 6976 --output-token-budget 1024 `
  --max-model-iterations 3 --max-model-attempts 1 `
  --output evaluation/pilot-120b-v3 --checkpoint evaluation/pilot-120b-v3.checkpoint.json
```

The evaluator writes per-attempt provider/model, full Git SHA, dirty-tree flag, scoring version, pass/fail/error, safe assertion evidence, violations, tool calls, active latency, wait, reported tokens, the supplied rate-source date, and list-rate estimated cost. If the rate date is omitted it records unknown rather than claiming a retrieval. `actual_billed_cost_usd` stays null. The scorer only sends a scripted primary approval after the pending preview exists, before approval there were no orders, and all applicable deterministic diet/allergen/budget assertions passed. It never retries an unknown commerce mutation. Keep the checkpoint and outputs to resume/reconcile; do not delete in-progress/error rows or rewrite old artifacts.

After the pilot, inspect the JSON summary and request owner review before expanding. A conservative second batch is IDs `2,3,4,7,8,10,12,14` (recommendation/clarification, allergen refusal, veg/dairy, normal order, soy/egg restrictions); with the same reservation that is another 256,000 worst-case tokens, so it cannot fit alongside the six-intent pilot under a 200,000 TPD ceiling on one day. Run on a later day or only after quota/limits change and the owner approves. Further official intents should proceed in batches of at most five under these assumptions (160,000 reserved tokens) with actual remaining quota substituted. Stop on any error/quota signal and inspect before resume.

Display the output after the run:

```powershell
.\.venv\Scripts\python.exe -c "import json; p=json.load(open('evaluation/pilot-120b-v3.json',encoding='utf-8')); rs=p['results']; print('revision/model/scoring:', sorted({(r.get('git_revision'),r.get('model'),r.get('scoring_version')) for r in rs})); print('pass/fail/error:', sum(r['status']=='pass' for r in rs), sum(r['status']=='fail' for r in rs), sum(r['status']=='error' for r in rs)); print('guardrail violations:', [v for r in rs for v in r.get('guardrail_violations',[])]); done=[r for r in rs if r['status'] in ('pass','fail','error')]; print('average tool calls:', round(sum(r.get('tool_calls',0) for r in done)/len(done),2) if done else None); print('active latency ms:', round(sum(r.get('active_latency_ms',0) for r in done)/len(done),1) if done else None); print('tokens:',sum(r.get('input_tokens',0) for r in done),sum(r.get('output_tokens',0) for r in done)); print('estimated USD:',round(sum(r.get('estimated_provider_cost_usd') or 0 for r in done),8)); print('not run:',sum(r['status']=='not_run' for r in rs))"
```

The tracking/Hinglish supplemental plan is to use a dedicated fresh account, first complete an approved ordinary order then ask for its current status; in a separate fresh conversation send one naturally mixed Hindi/English catalog request and verify grounded tool calls, same profile restrictions, and response language. Keep these results in a distinct smoke artifact with the same commit/model, and never blend them into the official 40-intent score. This checkout's existing `tests.live_agent_e2e.py` performs a tracking workflow, but it is a configured live integration script and was not run by this audit; the owner must check its setup and model/quotas before use. No Groq request was made by this audit.

## Deployment and submission blockers

1. Reconcile Dec 26 vs Dec 27 submission cutoff with the challenge portal; plan against Dec 26 11:59 PM IST.
2. Produce a real root README with setup/env instructions, feature status, endpoints, eval-token example, MCP Inspector steps, demo login, truthful benchmark numbers and known limitations. The present README is not adequate.
3. Commit only after owner review; preserve genuine multi-day history. Record the actual final HEAD and rerun checks on that revision.
4. Verify public repository visibility and permitted dataset redistribution; configure a live HTTPS frontend/API/MCP origin and verify `/health`, exact `/api/eval/token`, authenticated MCP initialize/list/call and browser SSE on that origin.
5. Run the current-version 5–8 intent pilot only with owner-approved remaining provider quota. Current historical result is too weak and mixed to stand in for it.
6. Capture a genuine 15–20 minute AI walkthrough, code-path explanation, one historical failure/fix, actual MCP Inspector evidence, live URL and the required three-line submission description. Keep the live link through Jan 31.
7. Confirm MongoDB replica-set/transaction support for group checkout/cleanup; deployment concurrency and multi-process SSE request replay are not proven. Do not advertise those as deployment verified.

**Readiness: not ready to deploy/submit yet.** Local contracts and regression coverage are broad, but the current model candidate has no current-code live benchmark, public runtime/Inspector evidence is absent, root README/submission package is incomplete, and current source is uncommitted. Do not infer live correctness from offline tests.

## Production readiness update (#74, 2026-12-26)

Prepared `render.yaml` for separate single-instance Express and FastAPI web services, `frontend/vercel.json` for the Vite SPA and direct React Router refresh, Python/Node version markers, an exact variable matrix and a submission-ready README. Added FastAPI CORS restricted to configured `ALLOWED_ORIGINS`, backend database readiness, and AI readiness paths. CORS is disabled by default when no origins are configured; production must set the exact deployed Vercel origin on both services. Render's assigned `$PORT` is used by the Python start command; Express already reads `PORT`.

No deployment URLs, public smoke tests, Inspector transcript, Atlas-from-host test or current live Groq pilot are available. Render free-tier sleep, cold start, 0.1 CPU/512 MB, ephemeral filesystem, no scaling and shared free-hours limits are documented in README. The blueprint keeps one AI instance because request replay/concurrency state is process-local. The official brief was not found in the repository, so requirement mapping remains based on project planning/audit files. The pasted task reports the portal deadline as 2026-12-27 11:59 PM IST; the older project internal freeze is 2026-12-26 8 PM IST.

Verification addendum (#74): `backend/npm test` passed; 179 AI tests passed with only the local MCP HTTP integration test file excluded; focused health/CORS tests passed (2); frontend tests and build passed, and the Vercel config JSON and lockfile check are valid. The MCP HTTP integration test remained active without completion output and was interrupted, so the current full AI suite is not claimed to pass. `git diff --check` passed. No Groq calls, Atlas writes, deploys or commits occurred.

#74.1 closes the local test interruption: the independent MCP HTTP integration passed in 59.08 seconds and the entire AI suite passed (180 tests, 65.55s). An authenticated local MCP initialize/list also found all eight mandatory tools. The timeout was due to repeated HTTPX SSL-context creation latency on this Windows workspace and reproduced outside the sandbox; no #74 defect was found.
