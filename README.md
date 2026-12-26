# Twiggy Genie

Twiggy Genie is a synthetic food ordering application and AI agent built for India AI Open Round 2, AI Engineer (Build). Users can discover catalog restaurants and dishes, maintain an owner-scoped cart, and ask a conversational agent to prepare an order preview. A user must approve the exact preview before the simulated order is placed.

**Deployment:** not deployed or verified. Public frontend: `https://<vercel-project>.vercel.app`; Express API: `https://<commerce-service>.onrender.com`; AI and MCP: `https://<ai-service>.onrender.com`. Replace these placeholders only after the owner deploys and smoke-tests the services.

## Problem and capabilities

Food ordering has constraints a chat model should not decide on its own. Twiggy keeps authoritative user, catalog, price, cart, eligibility and order state in Express/MongoDB. The AI service uses tools to read and request changes; Express validates each operation against current records.

Implemented in the repository:

- Signup/login, user profile, delivery addresses, dietary preference, allergens and budget.
- Restaurant/dish discovery from the supplied synthetic catalog, including city and eligibility filtering and estimated delivery time.
- Owner-scoped cart and group contributions, canonical server prices, version checks, preview and simulated order lifecycle.
- Eight mandatory remote MCP tools plus additive discovery/editing tools.
- LangGraph conversations over Streamable HTTP MCP, streaming messages/tool events, short-term checkpointed conversation state, and explicit order approval.
- Group invitations, order tracking, preference-aware and IST time-aware suggestions, Hinglish handling, and browser speech input/output where supported.

This list describes repository implementation. It does not assert that a public deployment or every browser feature has been verified. See [docs/PRE_DEPLOYMENT_AUDIT.md](docs/PRE_DEPLOYMENT_AUDIT.md) for evidence and open gaps.

## Architecture

```mermaid
flowchart LR
  Browser[React + Vite on Vercel]
  AI[FastAPI + LangGraph + MCP on Render]
  API[Express + Mongoose on Render]
  DB[(MongoDB Atlas)]
  LLM[Groq OpenAI-compatible API]
  Browser -->|Bearer REST + SSE| API
  Browser -->|Bearer conversation SSE| AI
  AI -->|official MCP Streamable HTTP client| AI
  AI -->|caller bearer to fixed API routes| API
  API --> DB
  AI -->|separate conversation checkpoint database| DB
  AI --> LLM
```

The AI process calls its configured public `/mcp` URL using the official MCP client. Tool authentication is request-scoped and forwarded to Express. The AI process does not access commerce collections. `AGENT_CHECKPOINT_MONGODB_URI` should use an Atlas identity scoped to the separate `twiggy_agent_memory` database. A process-local checkpointer is available for local development, but it loses conversations on restart and is not suitable for deployed configuration.

The model can propose tool calls. It cannot set the authenticated owner, catalog price, eligibility, or final order state. The backend checks the current profile and catalog at mutation, preview and placement. Orders above ₹2,000 require an additional persisted user approval.

## Stack and repository

| Path | Purpose |
|---|---|
| `frontend/` | React 19, Vite 7, JavaScript, browser APIs and client routes |
| `backend/` | Node.js 22, Express, Mongoose, auth, commerce rules and lifecycle |
| `ai-service/` | Python 3.12, FastAPI, official MCP SDK, LangGraph, evaluation runner |
| `dataset/` | Supplied restaurant, dish and intent files; see its README |
| `docs/` | AI contribution log and deployment/compliance audit |
| `PLAN.md`, `ARCHITECTURE.md`, `PROGRESS.md` | Planning, interfaces and recorded development evidence |

The data is synthetic. Twiggy does not take payment or arrange restaurant acceptance, courier service or delivery. Prices, ETA and lifecycle events are demo data/simulation. Allergen filtering is a catalog constraint, not medical advice.

## Local setup

Requirements: Node.js 22.12 or compatible 22.x, npm, Python 3.12, `uv`, and a MongoDB Atlas URI if running commerce integration flows. Each service has an independent lockfile.

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item ai-service/.env.example ai-service/.env
Copy-Item frontend/.env.example frontend/.env
```

Edit `backend/.env` with a development database URI and random JWT secret of at least 32 characters. Never use a production database for tests or seeding. In `ai-service/.env`, set an LLM key only for live model calls; offline tests use controlled fixtures. Vite proxy values are for local development only.

Install dependencies in separate terminals:

```powershell
Set-Location backend; npm ci
Set-Location ../ai-service; uv sync --frozen
Set-Location ../frontend; npm ci
```

Start services in separate terminals:

```powershell
# backend/
npm start

# ai-service/
uv run --frozen python -m app.run

# frontend/
npm run dev
```

Local origins are Vite `http://localhost:5173`, Express `http://localhost:5000`, and FastAPI `http://localhost:8000`. FastAPI calls local Express; the Vite development proxy maps `/commerce` and `/ai`. Production browser builds need absolute HTTPS service URLs and do not use this proxy.

Catalog seeding is explicit and is not part of startup:

```powershell
Set-Location backend
npm run seed
```

Run only against the intended development database after checking `MONGODB_URI`. The script upserts supplied catalog records; do not run it against a live deployment as a reset/cleanup operation. No public demo login is provided. Create a test account after local configuration.

## Environment configuration

| Variable | Service | Required for deployment | Safe example format | Secret | Source |
|---|---|---:|---|---:|---|
| `PORT` | Express and FastAPI | Host-provided | `10000` | No | Render injects this; do not hard-code it. |
| `NODE_ENV` | Express | Yes | `production` | No | Render service configuration. |
| `MONGODB_URI` | Express | Yes | `mongodb+srv://<user>:<password>@<cluster>/<db>?retryWrites=true&w=majority` | Yes | Existing Atlas cluster, owner supplies least-privilege credential. |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | Express | Optional | `10000` | No | Backend default/example. |
| `JWT_SECRET` | Express | Yes | `<random value, at least 32 characters>` | Yes | Generate and store as Render secret. |
| `JWT_ISSUER` | Express | Yes | `twiggy-genie-api` | No | Fixed application issuer. |
| `JWT_AUDIENCE` | Express | Yes | `twiggy-genie-clients` | No | Fixed application audience. |
| `JWT_EXPIRES_IN` | Express | Yes | `1h` | No | Backend token lifetime. |
| `ALLOWED_ORIGINS` | Express and FastAPI | Yes in production | `https://<frontend>.vercel.app` | No | Exact Vercel origin(s), comma-separated, no trailing slash. |
| `BACKEND_BASE_URL` | FastAPI | Yes | `https://<commerce-service>.onrender.com` | No | Deployed Express origin. |
| `SERVICE_HOST` | FastAPI local runner | Optional | `127.0.0.1` | No | Local `python -m app.run`; Render's Uvicorn command explicitly binds `0.0.0.0`. |
| `SERVICE_PORT` | FastAPI local runner | Optional | `8000` | No | Local runner and FastMCP setting; Render's Uvicorn command uses host-provided `PORT`. |
| `MCP_SERVER_URL` | FastAPI agent client | Yes | `https://<ai-service>.onrender.com/mcp` | No | Deployed AI origin plus exact `/mcp` path. |
| `LLM_BASE_URL` | FastAPI | Yes | `https://api.groq.com/openai/v1` | No | Existing Groq OpenAI-compatible API base. |
| `LLM_API_KEY` | FastAPI | Yes for chat | `<provider-issued key>` | Yes | Owner's existing Groq account; Render secret only. |
| `LLM_MODEL` | FastAPI | Yes | `openai/gpt-oss-120b` | No | Existing project model setting; confirm account availability. |
| `LLM_TEMPERATURE` | FastAPI | Optional | `0.1` | No | Existing sampling setting. |
| `AGENT_CHECKPOINT_MONGODB_URI` | FastAPI | Yes for durable conversations | MongoDB URI scoped to checkpoint database | Yes | Owner-provisioned Atlas credential. |
| `AGENT_CHECKPOINT_DB_NAME` | FastAPI | Optional | `twiggy_agent_memory` | No | Existing setting default. |
| `AGENT_CONVERSATION_RETENTION_HOURS` | FastAPI | Optional | `24` | No | Existing fixed retention period. |
| `AGENT_CONVERSATION_CLEANUP_INTERVAL_SECONDS` | FastAPI | Optional | `300` | No | Existing cleanup interval. |
| `HTTP_TIMEOUT_SECONDS` | FastAPI | Optional | `10` | No | Existing service setting. |
| `LLM_TIMEOUT_SECONDS` | FastAPI | Optional | `30` | No | Existing bounded model timeout. |
| `LLM_MAX_OUTPUT_TOKENS` | FastAPI | Optional | `1024` | No | Existing output limit. |
| `LLM_INPUT_TOKEN_BUDGET` | FastAPI | Optional | `8000` | No | Existing input budget. |
| `LLM_MAX_ATTEMPTS` | FastAPI | Optional | `2` | No | Existing retry bound. |
| `LLM_REQUEST_DEADLINE_SECONDS` | FastAPI | Optional | `45` | No | Existing request deadline. |
| `LLM_TEST_ATTEMPT_PACING_SECONDS` | FastAPI | Optional | `0` | No | Keep production at `0`; only set for quota-controlled evaluation. |
| `AGENT_MAX_MODEL_ITERATIONS` | FastAPI | Optional | `8` | No | Existing graph loop bound. |
| `AGENT_MAX_TOOL_CALLS` | FastAPI | Optional | `8` | No | Existing tool-call bound. |
| `AGENT_HISTORY_MAX_MESSAGES` | FastAPI | Optional | `40` | No | Existing history bound. |
| `AGENT_HISTORY_TOKEN_BUDGET` | FastAPI | Optional | `3000` | No | Existing history budget. |
| `VITE_COMMERCE_API_BASE_URL` | Vercel frontend build | Yes | `https://<commerce-service>.onrender.com` | No | Deployed Express origin; compiled into public browser assets. |
| `VITE_AI_API_BASE_URL` | Vercel frontend build | Yes | `https://<ai-service>.onrender.com` | No | Deployed FastAPI origin; compiled into public browser assets. |

The backend `.env.example` lists its runtime, Atlas, JWT and CORS variables; the AI `.env.example` lists its runtime/model/checkpoint variables. Vite only exposes `VITE_*` values to the browser. Render's blueprint marks secrets `sync: false`, so they must be entered in the dashboard and are not stored in Git.

## MCP and evaluation contracts

FastAPI exposes Streamable HTTP at `/mcp`. Every request must carry a bearer token; the server validates it through Express and forwards that caller token for each commerce operation. Use HTTPS publicly. The exact mandatory tools are:

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Inputs and outputs are typed. Additive tools may be present. Do not change these names or substitute an ordinary REST-only mock for the evaluator's MCP client. The external MCP contract cannot prove a human said “yes”; a third-party client must obtain and correlate real user approval before placement. The web approval node enforces this in its flow.

`POST /api/eval/token` is public, requires no login or private evaluation key, accepts strict profile fields and returns exactly `{ "token": "..." }`. Each successful call creates a fresh synthetic user. Example after deployment:

```powershell
$ai = 'https://<ai-service>.onrender.com'
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 } | ConvertTo-Json
$result = Invoke-RestMethod -Method Post -Uri "$ai/api/eval/token" -ContentType 'application/json' -Body $profile
$token = $result.token
```

Use the returned token as `Authorization: Bearer <token>` when connecting MCP Inspector to `https://<ai-service>.onrender.com/mcp` with Streamable HTTP. Discover tools first, then call read-only `search_restaurants`. For stateful testing use a fresh token and follow catalog → cart → preview → explicit user approval → placement. Keep tokens out of source, public issues and screenshots. After deployment, smoke-test:

```powershell
Invoke-RestMethod "$ai/health/ready"
Invoke-RestMethod -Method Post -Uri "$ai/api/eval/token" -ContentType 'application/json' -Body $profile
```

Local integration tests exercise actual MCP SDK initialization, discovery and calls. Public MCP Inspector operation and public URL availability are not established.

## Evaluation and evidence

The supplied `dataset/intents.json` has 40 requests. The runner is `ai-service/app/evaluation.py`; it records attempt-level results and supports checkpoints. Existing aggregate artifacts are historical and combine earlier revisions, model and scoring versions. The audit reports 8 pass, 21 fail and 21 error over 50 attempts (16.0% pass per attempt; 27.6% among 29 non-error completions). These numbers are not a score for the current candidate.

The repository records 179 passing offline AI regression tests, backend and frontend tests, and a frontend production build in the latest #73.6F development log. The task owner separately reports manual browser checks for English, Hindi and Hinglish order workflows. Those are distinct evidence sources: offline tests are not a live model benchmark, and owner-reported browser checks are not a deployment check. No current public endpoint, live Groq result for this candidate, or production smoke test is claimed here. Untracked intermediate evaluation artifacts in this checkout are intentionally preserved and are not included or modified by this README update.

For live evaluation, review `docs/PRE_DEPLOYMENT_AUDIT.md`, check provider dashboard quota and runner worst-case reservation before invoking Groq. Do not report estimated provider cost as billed cost, mix revisions, or omit errors/skips.

## Deployment preparation

This configuration creates no cloud resources and incurs no paid-service provisioning. The root `render.yaml` describes separate Express and FastAPI services. In Render, connect the repository and create the Blueprint; enter environment values once origins exist. The AI service is configured for one instance to preserve existing in-process request-replay and concurrency behavior. Do not scale it without changing that state handling.

For Vercel, import this repository as a separate project and set **Root Directory** to `frontend`. `frontend/vercel.json` configures Vite, `npm ci`, `npm run build`, `dist`, and a React Router SPA fallback. Set `VITE_COMMERCE_API_BASE_URL` and `VITE_AI_API_BASE_URL` to target HTTPS origins and redeploy; Vite values are compiled into static assets. Set exact Vercel origin(s) in `ALLOWED_ORIGINS` on both Render services. Browser API and SSE requests go directly to Render; Vercel does not proxy them.

Deployment order:

1. Confirm Atlas network allow-list access from Render and set up scoped commerce and checkpoint credentials. No database reset or reseed is required.
2. Create Express on Render; set Atlas, JWT and CORS values; wait for `/api/health/ready`.
3. Create AI on Render with Express HTTPS URL, its public `/mcp` URL, Groq key/model, CORS origin and separate checkpoint URI; wait for `/health/ready`.
4. Create Vercel with both API origins. Add the final Vercel origin to both Render services' `ALLOWED_ORIGINS`, then redeploy them.
5. Verify browser login, route refresh on `/groups/join/<inviteCode>` and `/orders/<id>`, cross-origin chat/order SSE, eval token, authenticated MCP tools and two-user isolation. Publish links only after these checks.

Render Free currently provides 0.1 CPU and 512 MB per web service, can spin down after 15 idle minutes and take around a minute to resume, uses ephemeral local files, cannot scale beyond one instance and does not provide private network ingress. Free is intended for previews/hobby use, not production availability. Two services share the workspace's 750 monthly free instance-hours. Render permits long-lived HTTP responses, but free cold starts, CPU/RAM, possible restarts and in-process replay/concurrency make SSE/MCP reliability unproven. Vercel static hosting suits the built SPA. See [Render Free instances](https://render.com/docs/free), [Render web services](https://render.com/docs/web-services), [Render compute plans](https://render.com/docs/compute-plans), and [Vercel Vite deployment](https://vercel.com/docs/frameworks/frontend/vite).

## Submission status and limitations

- Public GitHub visibility and live URLs need owner verification; this checkout does not establish them.
- Render/Vercel settings are prepared, but service creation, Atlas reachability from Render, public CORS/SSE, MCP Inspector, live Groq behavior and deployed browser behavior remain unverified.
- Historical intent evaluation is weak and mixed across versions. A current-code benchmark remains a submission risk if quota permits.
- MongoDB transaction support for group checkout and deployment-level concurrency/replay need verification on the actual Atlas/host setup.
- The official challenge brief was not present in the inspected repository. Requirement mapping is based on `PLAN.md`, `ARCHITECTURE.md`, `CODEX_PROMPTS.md`, `AGENTS.md` and the repository audit, not an independent official compliance decision.
- The task reports an authenticated portal deadline of Sunday, 27 December 2026, 11:59 PM IST. Repository planning also describes an internal Saturday, 26 December deadline. Follow the portal for the external cutoff and retain its record with the owner.

AI assistance is recorded in [docs/AI_USAGE_LOG.md](docs/AI_USAGE_LOG.md). Project history and verification limits are in [PROGRESS.md](PROGRESS.md). This project is synthetic and has no real payments or deliveries.
