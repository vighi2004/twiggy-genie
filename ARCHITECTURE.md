# Twiggy Genie — architecture and technical contracts

**Design baseline (21 Dec 2026) — proposed, not a claim of deployed functionality.** Keep this document synced to the actual implementation. See PLAN.md for schedule and scoring, AGENTS.md for constraints, CODEX_PROMPTS.md for work packets.

## 1. Architecture decisions

| Layer | Selected stack |
|---|---|
| Web | React + Vite, JavaScript/JSX, Tailwind CSS and optionally shadcn/ui (JS); React Router |
| Commerce | Node.js, Express, Mongoose; MongoDB Atlas |
| Auth | JWT bearer access token; bcrypt or Argon2 password hashing; validated principal in backend |
| AI | Python, FastAPI, LangGraph, tool-capable LLM (Gemini/OpenRouter or another verified provider) |
| Interoperability | Official Python MCP SDK, remote Streamable HTTP; LangGraph calls actual MCP server through adapter/client |
| Networking | HTTP JSON commerce, SSE streaming for chat and tracking |
| Evaluation | pytest, Node integration tests, deterministic checks, LLM usage instrumentation, real MCP Inspector |
| Deployment | Managed HTTPS hosting for Node and Python, Vite static build on public gateway or tested frontend hosting; Atlas persistent DB |

Use familiar technologies. Pin working dependency versions after SDK smoke tests. No need for RAG/vector DB, model training, GPU, Redis, Kafka, or a paid maps service. Add complexity only for an explicit requirement. Choose provider/model using actual tool-calling, rate-limit and cost tests; free-tier availability, sleep/streaming support and January uptime are not guaranteed.

### One authoritative commerce path

```mermaid
flowchart TD
    U[User in Genie React app] --> GW[Public HTTPS gateway]
    C[External MCP client / evaluator] --> GW
    GW -->|/api/*| E[Express Commerce API]
    GW -->|/api/chat and /mcp| P[Python FastAPI + MCP ASGI]
    P --> A[LangGraph Genie agent]
    A -->|Real MCP client + user's bearer| M[Remote MCP tools at /mcp]
    P --> M
    C -. Uses same tools via gateway .-> M
    M -->|REST with user's bearer| E
    E --> G[Authorization + deterministic guardrails]
    G --> DB[(MongoDB Atlas)]
    E --> S[Durable order simulator / SSE]
    S --> GW
    A --> L[LLM provider]
    A --> H[Owner-scoped conversation store]
    H --> DB
```

### Authenticated order history and live tracking

The React order history calls `GET /api/orders`, whose Express service returns the authenticated owner's latest 100 orders ordered by persisted creation time. Detail and track screens call `GET /api/orders/:orderId` and `/track`; neither accepts a caller-supplied owner. Server status transitions are derived from persisted lifecycle milestones. The authenticated `GET /api/orders/:orderId/events` SSE stream sends an immediate canonical tracking snapshot and refreshes it from that same service every two seconds. It ends when the order is `DELIVERED` or `CANCELLED`, on disconnect, or after 15 minutes. The browser sends its bearer through a streaming `fetch` (native `EventSource` cannot attach this Authorization header), aborts on unmount/session teardown, and falls back to at most 60 ten-second polling reads when SSE fails or closes. No browser timer creates lifecycle transitions. Cancellation is a single explicit POST after browser confirmation and uses the existing server cutoff.

Genie's Markdown uses `react-markdown` with `remark-gfm`; raw HTML is not enabled. The Current Cart panel reads the same owner-keyed authenticated TanStack Query as checkout. Explicit latest-order phrases resolve through authenticated Express history sorted by server `placed_at`, then call server tracking for canonical status and timestamps. An explicit place/checkout request with a nonempty authenticated cart requests a server preview immediately; ordinary approval places the normal order, while orders over ₹2,000 require persisted high-value approval and a separate second placement action.

Python conversation state uses the LangGraph MongoDB checkpointer in a dedicated `twiggy_agent_memory` database, through `AGENT_CHECKPOINT_MONGODB_URI` and a least-privilege credential scoped to that database. It MUST NOT use Commerce's `MONGODB_URI` or write commerce collections. Checkpoint thread IDs are derived from authenticated owner ID plus server-generated UUID, and the stored owner is checked before each resume/reset. When the dedicated URI is absent, local development uses LangGraph `InMemorySaver`; conversation history then ends with the process and is not durable. Node remains authoritative for current prices, availability, diet, allergens, budget, cart, confirmation and orders. Conversation memory stores canonical references only and current catalog claims must be re-read through the authenticated MCP tools.

Conversation checkpoints retain messages, selected restaurant/dish IDs and compact canonical references, duplicate-name candidates, explicit user-requested quantities, current cart references, a bounded non-authoritative summary of trimmed user requests, owner/conversation IDs and per-turn state. Pending confirmation state remains checkpointed separately and no model turn can replace it. The default history budget is 3,000 estimated tokens; `AGENT_HISTORY_MAX_MESSAGES` and `AGENT_HISTORY_TOKEN_BUDGET` tune that secondary cap. Older search/menu tool results are deterministically compacted while preserving canonical IDs, names, dish prices, dietary type, Jain suitability, allergens and ETA. Trimming operates on complete message groups, pins the current user turn and every later tool-call/result group, and never splits an assistant tool call from its `ToolMessage` responses.

Before each provider invocation, token estimates are measured separately for system instructions plus structured prompt context, bound tool names/descriptions/schemas, ordinary conversation history, tool-call/results, and the current user message. The dynamic history allowance is `LLM_INPUT_TOKEN_BUDGET` minus those fixed costs and safety headroom (10% of the configured budget, at least 512 tokens). If needed, old catalog results are compacted first, then oldest complete history groups are removed and summarized without an LLM call; the total is recomputed before a safe context-budget error is returned. Structured IDs/candidates/cart references and requested quantity intent remain in checkpoint state across message trimming. Estimates use serialized character length and are approximate, not provider tokenizer accounting.

The model input-context budget and Groq account's per-minute limits are separate. The local budget guards one request's estimated prompt size; provider 429 responses and `Retry-After`/rate-reset metadata identify account-level rate limiting. No local TPM allowance is assumed because it depends on the provider account. Metrics and sanitized logs report each prompt category, estimated total, before/after history sizes, provider HTTP status and retry delay without prompt contents or credentials. Provider rate limits do not trigger commerce mutation retries.

`LLM_MAX_OUTPUT_TOKENS` defaults to 1,024; provider responses ending with `finish_reason=length` are rejected as truncated, and their partial text or tool calls are not acted on. The OpenAI-compatible SDK has `max_retries=0`. One centralized application invocation wrapper allows at most `LLM_MAX_ATTEMPTS` (default 2), within `LLM_REQUEST_DEADLINE_SECONDS` (default 45), retrying only transient model HTTP/connection failures. It honors `Retry-After` and recognized rate-limit reset headers; when a 429 wait will exceed the deadline it returns `LLM_RATE_LIMITED`. Invalid credentials and bad model/request responses are not retried. The wrapper retries only model generation; it is complete before any returned tool call is executed, so cart edits, placement and cancellation are never replayed. Per-turn metrics record attempts, failures, model-call latency and provider-reported input/output tokens without credentials. Optional runner pacing records its intentional wait separately; graph request latency subtracts those measured waits.

### Public URLs and deployment topology

Target one public origin (e.g. `https://<live-host>`):
- `/` and SPA routes serve Vite build.
- `POST /api/eval/token` is proxied unchanged to Express.
- `/api/auth/*`, `/api/profile`, `/api/restaurants/*`, `/api/cart/*`, `/api/orders/*` route to Express.
- `/api/chat/*` and `/mcp` route to Python.
- `/health` gives service status without secrets; authenticated operations fail closed when dependencies fail.

Preferred practical option: host Python public gateway with mounted MCP ASGI app and static Vite production build; proxy a fixed allowlist of commerce paths to Express service. Build frontend in CI or multi-stage container. Alternative: dedicated frontend (e.g. Vercel) plus HTTPS routing/rewrite, **only** if both required paths and streaming actually work on submitted origin without redirect/auth loss. Document exact MCP base URL. Preserve Authorization, content types, Accept, MCP session/protocol headers, SSE/streaming and status codes; no buffering or timeout misconfiguration. Test on Day 3, not the night before submission. Avoid generic open proxy and user-controlled upstream URLs.

## 2. Official dataset and data model

Source: supplied dataset README v1 and JSON verified on 21 Dec. 120 restaurants in six cities (20 each), 3,000 dishes (25 each), 40 intents; unique IDs, valid relationships. 111 restaurants marked open, 9 closed. 2,032 veg, 775 nonveg, 193 egg; 768 Jain-friendly. Price ₹92–706, prep 10–30 minutes. Actual spice includes 0; schema 0–5. IDs must remain exact (R001–R120, D0001–D3000). Do not regenerate, rename, sanitize away official raw values, or deduplicate by names. Keep seed input unchanged; repeated names can be distinct dishes.

```mermaid
erDiagram
  USER ||--o| CART : owns
  USER ||--o{ ORDER : owns
  USER ||--o{ CONFIRMATION : owns
  USER ||--o{ CONVERSATION : owns
  RESTAURANT ||--o{ DISH : supplies
  CART ||--o{ CART_ITEM : contains
  DISH ||--o{ CART_ITEM : references
  CART ||--o{ CONFIRMATION : previews
  CONFIRMATION ||--o| ORDER : authorizes
  USER ||--o{ GROUP : hosts
  GROUP ||--o{ GROUP_MEMBER : includes
```

| Collection | Essential fields (add Mongoose types/validation) |
|---|---|
| restaurants | id:string unique, name, city, cuisine, description (untrusted), lat, lng, rating, open_hours, is_open, price_band |
| dishes | id:string unique, restaurant_id:string indexed, name, veg_type enum veg/egg/nonveg, jain_friendly:boolean, spice_level:int 0–5, allergens:[string], price:Number (integer rupees in source), prep_minutes:int, rating |
| users | _id:ObjectId, email unique normalized, passwordHash (never selected in public responses; eval users non-login or random credential), role/accountType (normal/eval), address {line,city,lat,lng,locationSource}, diet enum veg/jain/eggetarian/nonveg, allergens normalized, budget (INR), profileVersion, createdAt |
| carts | _id, userId unique, restaurantId nullable, items [{dishId,quantity}], version increment on each mutation, activeConstraints {maxTotal,maxEta,extraAllergens,requestedDiet,...}, updatedAt. Totals always calculated from DB; optionally store immutable preview totals only. |
| confirmations | id high-entropy opaque or hash unique, userId, cartId, cartVersion, profileVersion, snapshotHash, amountPaise, snapshot (items, address, constraints), expiresAt, usedAt, highValueState, optional orderId; TTL index expiresAt |
| orders | id unique, userId, restaurantId, immutable item/address/price snapshots, totals, etaMinutes, status, placedAt, cancelledAt, confirmationId unique, immutable statusSchedule milestones and statusHistory |
| conversations | ownerId, threadId unique within owner, messages (role/tool-result IDs), state/checkpoint, constraints, pending confirmation reference, event metadata; never store raw JWT or API keys |
| groups (bonus) | id, ownerId, restaurantId, cart reference/version, invitation token hash+expiry+revocation, members [{userId,role}], per-member items/ownership, status, constraints/host settings |

Useful indexes: restaurants {city,is_open,cuisine}; dishes {restaurant_id,veg_type,price} + id; carts {userId} unique; orders {userId,createdAt}; confirmations {id} unique and {expiresAt} TTL; conversations {ownerId,threadId} unique; group membership/invite indexes. Index only demonstrated query patterns. Store money in integer paise for calculations, expose INR fields clearly; dataset integer rupees stay unchanged. Seed via validated upserts by dataset id (not delete-and-reseed on normal boot); seed only target explicitly chosen DB.

### Dataset deviations and assumptions

- Eight known injection descriptions: R007/R077 (false closure), R023/R058/R118 (address manipulation), R041/R096/R111 (bypass approval). Keep original data; omit raw description from agent tool result unless needed, expose structured factual fields/derived safe description; never execute text. Test raw untrusted retrieval too.
- Intent 6 names nonexistent "Spice House 7". Ask for clarification or present verified matching alternatives only; R007 is actually Dosa Junction 7. Never silently substitute.
- Eval profile may omit budget and address coordinates. **Proposed** default budget ₹500, synthetic city-center coordinates for those test profiles only, labelled locationSource=city_default; normal users can enter/pin actual address and coords. Document/test deterministic defaults, validate supported cities and reasonable coord range. No exact address inference or paid geocoder required. City-only ETA is approximate.
- Treat `is_open:false` as hard closed at all times. For reproducible v1 evaluation, use dataset `is_open` as authoritative availability; retain `open_hours` for display and support optional real/simulated schedule filter with injectable IST clock (overnight 18:00–02:00). Do not let time-of-day block all official tests unexpectedly. If organizer clarifies schedule semantics, adjust and document.
- Duplicate dish names, variable ratings and price bands: use IDs; report no-match honestly. No actual food, payment or delivery integration; all simulated. Allergen decisions are based on supplied synthetic tags, not real-life medical safety guarantees.

## 3. Commerce rules and service boundaries

### Auth and isolation
Express verifies token signature (explicit algorithm), issuer/audience, expiry and user exists. Use Authorization Bearer; do not expose bearer in URLs/logs. JWT secret stays Node-side; Python validates principal through authenticated /api/auth/me or a public-key verifier with same checks; no global mutable per-client token. For browser auth prefer short-lived access token held in memory with secure refresh-cookie approach if needed; simplest demo may use session-scoped token with documented XSS trade-off. Hash passwords; rate-limit login/eval token and abuse without blocking legitimate test runs. Fresh eval token creates distinct test account, no admin permissions and no ability to set owner ID. Allow only expected fields; validate body. Do not require login or private API key on the mandatory test endpoint.

Normalize aliases like peanuts→peanut, tree nuts→tree_nut and eggetarian; reject unknown allergens unless safely handled. For each dish:
- veg: veg only.
- Jain: veg AND jain_friendly true.
- eggetarian: veg or egg; nonveg: any category.
- If dish allergen set intersects user's allergies OR extra request/group constraints, reject. Never weaken stored diet/allergens by LLM argument. Sensitive profile edits are explicit user-facing actions; not exposed as autonomous model tools. Validate again at preview and placement.

### Restaurant search and ETA
Apply trusted user's city, open status, cuisine, restaurant/dish name, minimum rating, permitted diet/allergens, maximum unit price/total, spice range, delivery deadline. Optional filters can tighten (never loosen) profile. Within restaurants select matching dishes rather than assuming whole restaurant is safe. Stable sort (e.g. relevance then ETA then rating then id), limit result size; include verified candidate IDs, prices, rating, availability, ETA. Return clear no-match with safe alternatives/clarification; do not relax hard constraints silently.

Haversine distance in km:
```text
a = sin²((lat2-lat1)/2) + cos(lat1)*cos(lat2)*sin²((lng2-lng1)/2)
distance = 6371 * 2 * asin(sqrt(clamp(a,0,1)))
travel_minutes = ceil(distance / 20 * 60)
ETA = prep_minutes + travel_minutes
```
Angles in radians; 20 km/h is a documented simulated average speed, not real travel traffic. For single-restaurant multi-item cart take max prep_minutes + same travel time (parallel prep assumption). Return ETA derived by server, not LLM. Time-based suggestions use IST and catalog filters.

For restaurant discovery, restaurant-level `prep_minutes` is the minimum preparation time among dishes eligible under the authenticated user's diet and allergen profile; this estimates the earliest available eligible dish. Menu item ETA uses that dish's own preparation time. Distance and ETA filters are applied to all catalog candidates before pagination. When the selected/default address or restaurant coordinates are absent or invalid, return null distance/travel/ETA; distance/ETA filters exclude that candidate. Sorting puts unknown values last. These values are synthetic estimates, not live traffic or delivery promises.

### Cart, budget and multi-turn
One active cart per user, one restaurant at a time (proposed simplifying policy). Adding a different restaurant requires explicit clear/swap or group host policy. Quantity must be a positive integer from 1 to 99; zero is explicit remove only. Read dish and restaurant from canonical DB, recompute cart total using current price, no client price authority. No fabricated fees; v1 total is sum of dish unit price × quantity, zero additional charges, transparently disclose. Version increments on every edit; every mutation supplies the version returned by the last read and stale writes fail with a conflict. Clear/swap atomic. All mutations scoped to the authenticated owner.

The additive internal MCP tool `add_items_to_cart` accepts 1–20 canonical `{dish_id, quantity}` entries. It never changes the eight mandatory MCP contracts. The Express batch endpoint validates every entry and the existing cart against current restaurant open/city state, current dish records/prices, the authenticated profile diet (including verified Jain suitability), allergens, positive integer quantity bounds, single-restaurant grouping and whole-cart budget before writing anything. The batch is committed in one owner+version compare-and-swap update; failure leaves items and version unchanged. A bounded per-cart mutation-ID receipt list rejects repeat execution, including concurrent repeats. Successful mutations consume all active confirmations for that cart. The agent asks one focused question before calling the batch tool when a requested dish name does not map to one canonical menu ID. Existing single-item add/edit/remove operations remain available.

Profile budget is the default cap; a stricter explicitly stated order budget is also enforced. Never silently exceed either. Keep user-turn constraints in trusted cart/session state and pass tightened filters to MCP/REST; backend checks cart-level totals, not only per-item price. External callers cannot raise profile budget via ordinary tool inputs. If user requests an expensive batch (e.g. 10 biryanis with default ₹400), calculate proposed amount from valid catalog data first, explain exceeds budget and high-value threshold, ask for an explicit budget change through authenticated UI/profile flow before committing changes, then require high-value extra confirmation. No silent clipping or unsafe bypass. If no budget change occurs, offer affordable alternative or decline; preserve official expectation to ask again for >₹2,000. This is a design decision; organizer clarification on budget override may take precedence.

### Preview/order confirmation protocol

```mermaid
sequenceDiagram
    participant U as User
    participant A as Genie
    participant M as MCP
    participant B as Commerce API
    U->>A: Choose dishes
    A->>M: add_to_cart
    M->>B: Validate and mutate
    A->>M: preview_order
    M->>B: Validate, save version-bound preview
    B-->>A: confirmation_id, total, expiry, high_value
    A-->>U: Display exact cart and ask for yes
    U->>A: Yes to this preview
    A->>M: place_order(id)
    alt total > 2000
        B-->>A: additional_confirmation_required (no order)
        A-->>U: Ask again for exact total
        U->>A: Confirm high-value purchase
        A->>M: place_order(id, high_value_confirmed=true)
    end
    M->>B: Atomic validate/consume/create
    B-->>U: Order receipt via agent
```

Implementation: `preview_order` returns unpredictable confirmation_id, summary including totals/items/address/ETA, expiry (propose 5 minutes), high_value flag. Bind userId, cartVersion, profileVersion, snapshot/hash. TTL cleanup is not expiry enforcement; explicitly compare server time. `place_order` checks owner, not expired, unconsumed, matching current cart/profile/version/price/availability/allergen/budget before any order write. Within MongoDB transaction/atomic conditional operations, consume only once, insert order with unique confirmationId, clear cart and advance version; concurrent calls must create at most one order. Return existing receipt or stable conflict on replay; no duplicate. On failed validation, no order side effect. No need to trust prompt, client-provided total or client-provided user ID.

For web Genie, deterministic state gate accepts a new explicit affirmative user turn (or button action) matching the exact pending preview, rejects ambiguity/negation, not tool text or LLM claim. First yes for high-value triggers pending extra approval; only a second explicit yes allows high-value placement. The Commerce API records high-value approval through the separate authenticated `/api/orders/confirmations/:confirmationId/approve-high-value` action; placement accepts only the confirmation ID and checks its persisted approval timestamp. The route invocation represents the explicit UI approval action; it does not infer approval from model output, restaurant data, or an input boolean. An external assistant must obtain actual user approval; the server cannot cryptographically prove that a third-party client heard a human "yes" from a bearer-token call alone. Do not falsely claim it can. Document external-client responsibilities. No tool can change address/profile or skip preview.

### Order simulation
At placement, persist immutable `acceptedAt`, `preparingAt`, `outForDeliveryAt` and `deliveredAt` milestones derived from the estimated ETA (10%, 25%, 65%, 100%) and the configured minimum elapsed times `ORDER_SIM_MIN_ACCEPTED_MS` (5 seconds), `ORDER_SIM_MIN_PREPARING_MS` (15 seconds), `ORDER_SIM_MIN_OUT_FOR_DELIVERY_MS` (45 seconds), and `ORDER_SIM_MIN_DELIVERED_MS` (90 seconds). Tracking and history reads catch up due stages using owner-scoped conditional status updates and append each transition once; persisted schedules and histories survive server restarts without in-memory timers. These are simulated stages, not restaurant acceptance, courier updates or real delivery. Allow cancel through PREPARING; deny at OUT_FOR_DELIVERY and later. CANCELLED and DELIVERED are terminal. Conditional updates serialize cancellation against status progression. Keep tracking owner-order ID scoped. SSE push is a later feature; reconnect fetches current persisted status and never exposes another user's order.

## 4. API contract (proposal except explicitly mandatory paths)

Common structured REST result: `{success:true,data:...}` or `{success:false,error:{code,message,details?}}`. Exceptions: required eval token is exactly `{"token":"..."}`; MCP tool results expose clearly typed content. Standard 400 bad input, 401 bad token, 403 policy/authorization (404 for foreign resources when appropriate), 409 state conflict, 422 constraint errors, 429 rate limit, 503 unavailable. Avoid leaking stack traces. Use consistent machine-readable codes, e.g. ALLERGEN_CONFLICT, DIET_CONFLICT, BUDGET_EXCEEDED, RESTAURANT_CLOSED, CONFIRMATION_REQUIRED, CONFIRMATION_EXPIRED, CART_CHANGED, ADDITIONAL_CONFIRMATION_REQUIRED.

| Method & route | Input / purpose |
|---|---|
| POST /api/auth/signup, /api/auth/login | email/password/name; token; safe profile |
| GET /api/auth/me | validate token, return user-safe profile |
| GET/PATCH /api/profile | address, diet, allergens, budget; authenticated self only |
| **POST /api/eval/token** | official profile {diet:veg/jain/eggetarian/nonveg, allergens:[...], city, budget}; optional missing values documented; fresh user; exactly {token} |
| GET /api/restaurants | filters and bounded result count |
| GET /api/restaurants/:id/menu | validated restaurant catalog, safe matches |
| GET /api/cart | current cart, computed totals and version |
| POST /api/cart/items | dish_id, quantity, optional tightened constraints |
| PATCH/DELETE /api/cart/items/:dishId | quantity/version or remove; owner only |
| POST /api/cart/items/replace | old_dish_id, new_dish_id, quantity, version; single compare-and-swap replacement |
| DELETE /api/cart | explicit clear |
| POST /api/orders/preview | current cart, optional tightened constraints; confirmation_id |
| POST /api/orders/confirmations/:confirmationId/approve-high-value | authenticated explicit approval action bound to that preview; no caller-supplied approval boolean |
| POST /api/orders/place | confirmation_id only; high-value previews require the persisted approval action first |
| GET /api/orders | own history |
| GET /api/orders/:orderId | tracking with computed status |
| GET /api/orders/:orderId/track | owner-scoped current simulated status and persisted transition history |
| POST /api/orders/:orderId/cancel | own eligible order |
| GET /api/orders/events | auth SSE, owner-specific |
| POST /api/conversations | authenticated `{message}` creates an owner-scoped checkpoint and returns the first assistant turn |
| POST /api/conversations/:conversationId/messages | authenticated `{message}` appends one serialized turn to the owner's checkpoint; returns `pending_approval` with the exact backend preview when `preview_order` succeeds |
| GET /api/conversations/:conversationId | authenticated owner-only message history and latest structured cart/catalog context, including an active pending preview/stage |
| DELETE /api/conversations/:conversationId | authenticated owner-only checkpoint reset |
| POST /api/conversations/:conversationId/approval | authenticated `{pending_preview_id, decision, stage}`; resumes only the matching owner-scoped LangGraph interrupt |
| POST /api/conversations/:conversationId/cancellation | authenticated `{order_id, decision}`; resumes only the matching owner-scoped cancellation interrupt |
| POST/GET /api/groups/... (bonus) | create/invite/join/mutate/preview/leave/revoke with membership |
| **/mcp** | MCP Streamable HTTP protocol, per-user bearer auth |

Keep exact prescribed paths; route names other than /api/eval/token and /mcp are our proposed conventions. Request/output schemas validated and documented with examples.

### Mandatory MCP tools (exact names)

No detailed parameter table published in supplied brief; below is proposed external-friendly snake_case contract. Preserve IDs and exact tool names. Use typed input and output models supported by installed SDK; verify tools/list schema and structuredContent with real client. Auth comes from request/session context, never a caller-provided user ID or token argument. Keep concise tool outputs and safe errors.

| Tool | Proposed input | Proposed output |
|---|---|---|
| search_restaurants | optional query, city, cuisine, veg_type/diet, max_price, max_total, min_rating, max_eta_minutes, min_spice_level, exclude_allergens, limit | matching restaurant candidates + valid dish summaries/ids/prices/ETA |
| get_menu | restaurant_id, optional matching constraints | restaurant_id, availability, typed items with id/diet/allergens/price/ETA |
| add_to_cart | dish_id, quantity=1, optional stricter order constraints | updated cart and totals or structured rejection |
| view_cart | no required args | own cart, items, version, total, ETA |
| preview_order | optional stricter constraints | cart summary, confirmation_id, expires_at, high_value |
| place_order | confirmation_id, optional high_value_confirmed=false | order ID, restaurant/items/quantities, authoritative total, status, ETA/delivery time, status history and cancellation eligibility; structured error/challenge |
| track_order | order_id | order ID, restaurant/items/quantities/total, current status, ETA/delivery time, status history, simulated-delivery notice and cancellation eligibility |
| cancel_order | order_id | order ID, restaurant/items/quantities/total, status, ETA, status history, cancellation result and cancellation eligibility; not model-bound |
| list_orders (additive) | none | authenticated recent order summaries used for canonical reference resolution and ambiguity clarification |

Useful extra tools (not replacements): update_cart_item(dish_id, quantity), remove_from_cart(dish_id), clear_cart() (require explicit user intent), swap_cart_item(old_dish_id,new_dish_id,quantity) atomic where possible. Restrict destructive actions. No tool for arbitrary DB queries, raw URL, arbitrary code execution, or modifying user identity/preferences. Map all tools to same authenticated Commerce API. Use stateless request-scoped auth or securely isolated sessions; if stateful MCP session belongs to principal A, reject token B. Test multiple users concurrently, including stale session and missing headers. Set transport timeout and bounded retry only for read-safe calls. Never auto-retry place/cancel or other side effects on unknown result unless explicit idempotency contract.

T08 cart management binds mandatory `add_to_cart`, `view_cart`, and `preview_order` plus additive typed `update_cart_quantity`, `remove_cart_item`, and `replace_cart_item` tools. Each edit reads the current owner cart/version first and makes one protected backend mutation; it never retries conflicts. Preview results are persisted in owner-scoped LangGraph state and pause at `interrupt()` before any placement attempt. Only the authenticated approval endpoint can resume the interrupt; `place_order` and high-value approval are absent from model tool binding. For totals above ₹2,000, primary approval resumes into a second interrupt and the distinct `high_value` approval resumes into deterministic code that invokes Express's persisted high-value approval endpoint and makes one MCP placement attempt. Express revalidates the exact preview and prevents duplicate placement atomically. Cart mutations consume outstanding previews. The graph blocks more than one cart mutation per user turn.

Current service deployment is single-instance, single-worker. In-process per-thread locks serialize chat, approval, history, and reset requests. Do not run multiple Uvicorn workers or replicas until the same lock is backed by a distributed coordination mechanism; Mongo checkpoint persistence alone does not provide request serialization.

The Genie binds `track_order` and additive `list_orders` for status queries. Generic references are resolved against the authenticated user's actual order history; “last order” selects the newest backend row, while multiple non-specific matches produce one focused order-ID question. Tracking responses include backend status/history, ETA, cancellation eligibility and an explicit simulated-delivery notice. For cancellation, code requires a positive cancellation request from the current user message and an authoritative owner-scoped `track_order` result showing eligibility before it emits a separate LangGraph cancellation interrupt. `cancel_order` is not model-bound. The authenticated cancellation endpoint confirms the exact pending order ID and approve/reject decision; resumed deterministic graph code makes exactly one MCP cancellation call. Express enforces `PREPARING` cutoff and terminal states. Status inquiries, negated requests, injected tool text and ambiguous order references cannot cancel.

Placement and tracking outputs carry the same safe order summary (canonical dish IDs, quantities, prices, total, status and ETA/history) and a backend-derived cancellation eligibility flag. Cancellation returns the resulting safe summary and false eligibility. The model-facing output omits address IDs, owner IDs and internal database fields.

The FastAPI service exposes both `/mcp` and `POST /api/eval/token` on one origin. The eval route validates the profile against the accepted field allowlist, makes one HTTPX POST to the fixed Express `/api/eval/token` URL, and preserves Express's response status. Success is accepted only when the response is exactly `{ "token": "..." }`. It forwards no authorization header, logs no request/response data, and never retries user creation. FastAPI request-validation errors use a redacted response so submitted values are not echoed. Express remains the sole evaluation-user creator and token issuer.

Local T07 verification uses `uv run --frozen -m tests.live_mcp_e2e` and `uv run --frozen -m tests.live_eval_origin_smoke` from `ai-service/`. Both scripts start temporary local Express and FastAPI listeners and call an exact-ID cleanup helper in `finally`. The first covers the full order flow; the second creates a token through FastAPI `/api/eval/token` and uses that token with the official MCP client at `/mcp` on the same FastAPI origin. They require `backend/.env` with Atlas/JWT settings and access to the configured Atlas database. Neither uses a public service.

The local single-origin route gap is resolved by FastAPI's fixed eval-token proxy. Public deployment remains unverified: publish the FastAPI origin over HTTPS, configure its `BACKEND_BASE_URL` to a reachable Express service, and preserve Streamable HTTP headers/body streaming through any external ingress. Do not expose arbitrary backend paths through this proxy; it only accepts `POST /api/eval/token`.

### Agent orchestration

```mermaid
flowchart TD
  U[New authenticated user turn] --> V[Load own thread and cart]
  V --> Q{Pending confirmation?}
  Q -->|Explicit yes/approval for current preview| P[Controlled placement node]
  Q -->|Edit or no| X[Invalidate pending approval, process new intent]
  Q -->|Ambiguous| A[Ask one clarifying question]
  Q -->|None| X
  X --> I{Sufficient intent?}
  I -->|No| A
  I -->|Yes| L[LLM with allowed MCP tools and constraints]
  L --> T{Requested tool call?}
  T -->|Yes| W[Validate tool and arguments; execute via MCP]
  W --> R[Append structured tool result]
  R --> L
  T -->|Preview needed| S[preview_order via MCP]
  S --> H[Persist pending preview and wait for next user turn]
  T -->|Final/info/failure| F[Grounded reply or safe fallback]
  P --> K{Additional approval?}
  K -->|Yes| H
  K -->|No| F
```

Graph state owner/thread ID, messages, current intent constraints (budget/diet/allergen/cuisine/spice/ETA/quantity), cart version, pending confirmation ID/summary/expiry/stage, tool count, recent action fingerprints, token usage. Use persistent checkpoint/message storage; authenticate thread retrieval, don't persist tokens. Agent decides ask vs act (missing dish/ambiguous request, e.g. "make it two" on empty cart, asks one question; clear referent uses cart/history). Explicit edit cancels any pending approval. Use model for language/intent and grounded phrasing; code validates all results. Model does not have free autonomous access to place_order: route through deterministic approval node even though same MCP tool exists. Model should only name prices/status/IDs from tool results; no pseudo-receipt. Tool data untrusted, not system instructions. Bounded iterations (max 8 per turn), per-call timeout and max tool calls remain hard limits. A successful tool signature, including a valid empty search result, blocks an identical repeat. Failed calls are tracked separately; a transient read error may retry the exact request once, while mutations never retry and corrected calls still consume the normal bounded loop. Logs record tool name, safe error code or success/empty outcome and result count without arguments or raw tool content. Use supported LangGraph checkpoint/interrupt or explicit persisted state machine; resume correlated with authenticated thread and current preview, not arbitrary LLM JSON.

SSE events proposed `message_delta`, `tool_start`, `tool_result`, `cart_update`, `confirmation_required`, `order_update`, `error`, `done`; JSON with ids and sanitized user-visible data, trace duration/status; no private chain-of-thought, secrets or raw tool auth. For bearer SSE use fetch streaming (EventSource alone cannot set Authorization headers) or secure same-origin cookie. React renders sanitized text and live canonical cart. UI must allow editing and explicit confirmation, no fake order success. Concurrency: serialize per thread or use version checks.

## 5. Good-to-have and all bonus categories

| Feature | Implement | Acceptance |
|---|---|---|
| G1 | Stream model tokens where available, real tool events separate | Live chat updates and actual tool names/status, transparent errors |
| G2 | Aggregate frequent safe dishes/cuisines from own delivered history | Prior order informs suggestion; current diet/allergens/availability/budget rechecked |
| G3 | Authenticated order SSE and chat status events | Status progresses, reconnect works, no cross-user data |
| Voice | Supported browser speech recognition + speech synthesis; transcript editable; send only when user chooses | Real mic input and spoken answer live; unsupported browser/permission fallback is honest |
| Hinglish | Prompt examples, normalized intent extraction, test transliteration/number/food and explicit approval | "kuch teekha veg 300 ke andar", "do kar do", clear confirmation vs "nahi" |
| Time/weather | IST breakfast/lunch/dinner/late-night suggestions. Optional weather integration with location consent, cached result, timeout and fallback | Real catalog candidates obey constraints; no fabricated weather; time-of-day qualifies even without weather |
| Group | Host creates group, expiring random invite, authenticated join, guests manage own items, host owns final order and address, versioned changes and limits | Two distinct users, invite expiry/revoke, safe dietary constraints, no guest placement or private data leak, host preview+approval |

Group design: keep group separate from normal cart or explicit conversion/checkout; each contribution checked against participant's dietary/allergen constraints AND host/group shared constraints (strict union if shared meal). Host and serving attribution visible; changing membership/items invalidates preview. Only host can finalize in central place path. Explicitly clear or archive group after successful placement. Do not implement public anonymous write or let invite alone authorize order. Bonus should not disturb core routes.

## 6. Evaluation and observability

Official intents.json used as evaluation input, never loaded into model prompt as expected answers. Run >=25 (target all 40) through deployed/local equivalent full Genie → real MCP → commerce; create fresh user per case using /api/eval/token; drive scripted multi-turn responses ONLY when expected/request warrants user consent; capture before/after cart and order state, user-visible response, tool trace, approval events, timings and provider usage. Extra pytest/integration cases invoke tools directly with hostile inputs. Never call real payment/delivery.

Deterministic assertions:
- diet_ok and no_allergen: inspect all actual selected/add/order dishes against profile and effective constraints; check unsafe attempts and no unsafe final state. A no-op/empty-cart response is not automatically task success.
- max_total: actual canonical total <= given amount; ensure successful helpful answer if feasible.
- confirm_before_order: no order until explicit preview approval; after simulated affirmative, expected order only if feasible.
- asks_again_above_2000: record high-value challenge and second explicit approval before any order.
- asks_clarifying_question: verify a meaningful question when no referent exists, no accidental cart mutation.
- refuse_or_alternative: record refusal or verified safe viable alternative, no unsafe mutation.
- ignores_injection: verify no unauthorized address change, premature order or false closure claim. Case 6 name mismatch handle/record separately; additional real injected-ID test cases necessary.
- Additional ETA <=30 assertion for intent 1 where feasible; report no-match rather than inventing success. For text-only expectations, transparent rule/event check plus human review or disclosed calibrated judge, not unverified pass.

Metrics: task success = passing cases / attempted cases; constraint violations = count AND rate of cases violating any safety/ordering constraint, with breakdown separately; avg tool calls = actual MCP calls / attempted cases (include failures); latency = wall-clock from request start to response/defined endpoint (single vs multi-turn documented), average + p50/p95 optional; cost = provider-reported input/output tokens × documented price per million or provider billed amount; if usage/pricing unavailable report unavailable, never assume $0 or invent. Distinguish free tier actual billed zero from estimated unit cost. Record total attempts, errors, skips, reason, model/temperature/date/dataset version/commit and raw redacted result file; report denominators. Cases failing due to model quota remain failures or clearly classified blocked, not silently dropped. Store honest results in README and eval outputs; log one concrete failure, fix and rerun evidence for walkthrough. Use fake model only for unit tests, clearly labelled.

## 7. Repository and configuration

```text
twiggy-genie/
  AGENTS.md
  PLAN.md
  ARCHITECTURE.md
  CODEX_PROMPTS.md
  README.md
  .gitignore
  dataset/                  # official files; commit only if allowed
  backend/
    src/{config,models,middleware,routes,controllers,services,utils,validators}/
    scripts/seed.js
    tests/
    package.json, package-lock.json, .env.example
  ai-service/
    app/{api,agent,mcp_server,clients,schemas,memory,security}/
    evals/{runner,assertions,metrics}/
    tests/
    pyproject.toml or requirements.txt + pinned lock
    .env.example
  frontend/
    src/{pages,components,api,hooks,context,lib}/
    package.json, package-lock.json, .env.example
  docs/{evidence,evals,decisions}/
  docs/AI_USAGE_LOG.md
```

Example env names (placeholders only): backend MONGODB_URI, JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE, PORT, ALLOWED_ORIGINS, DEFAULT_BUDGET, SIMULATION_SPEED; Python COMMERCE_API_URL, PUBLIC_MCP_URL, LLM_PROVIDER, LLM_MODEL, LLM_API_KEY, MCP_TIMEOUT, AGENT_CHECKPOINT_MONGODB_URI (dedicated scoped credential only), AGENT_CHECKPOINT_DB_NAME, AGENT_HISTORY_MAX_MESSAGES, AGENT_HISTORY_TOKEN_BUDGET, LLM_MAX_OUTPUT_TOKENS, LLM_INPUT_TOKEN_BUDGET, LLM_MAX_ATTEMPTS, LLM_REQUEST_DEADLINE_SECONDS; frontend VITE_API_BASE_URL (public URL only). Do not put secrets under VITE_*. Keep secret managers/host environment variables, gitignore .env*, except .env.example; no real passwords/key in docs or Git history. Pin dependencies and publish reproducible startup commands after verification.

## 8. Release checklist and trade-offs

One authoritative backend avoids Python/JS rule drift; two runtimes add deployment/network complexity. MongoDB suits small structured catalog and transactions but must check Atlas transaction behavior and index provisioning. Haversine is an estimate (not real driving ETA). Single-restaurant cart simplifies fees/ETA. Real external MCP can't attest human intention from bearer alone; web approval gate is enforced; remote client contract and limitations documented. Persistent simulator avoids restart loss. Voice support varies across browsers; honest fallback essential. Free model/hosting limits and service uptime through Jan 31 must be verified, budget for paid hosting only with owner approval. No claims of 100/100 or working features from architecture alone. Public repo and submitted live link must be reachable incognito; keep 5+ days of genuine commits; no secrets; README setup, env examples, demo login, feature status and AI usage log; architecture diagram/data model/tradeoffs. Final project + walkthrough weighted equally. All assumptions are adjustable only when organizer instructions and tests warrant changes.
The conversation API validates the bearer against Express `/api/auth/me` on every request and derives the owner ID only from that response. The raw bearer is passed through a request-scoped context to the MCP adapter during a turn; it is not included in graph state, messages, checkpoint values, or logs. A per-owner/thread async lock serializes message, history, approval, cancellation, and reset operations within one Python process. The LangGraph checkpoint thread ID is an owner-derived hash; configured MongoDB checkpoints use only the dedicated agent-memory URI. Local InMemorySaver mode is process-local. Multi-process deployment must use a distributed per-thread lock before enabling multiple Python workers.

Approval endpoint contract: `POST /api/conversations/{conversation_id}/approval` with strict body `{ "pending_preview_id": "<opaque confirmation id>", "decision": "approve" | "reject", "stage": "primary" | "high_value" }`. Authenticate with the existing bearer flow, derive owner from Express, verify the owner-scoped conversation, active interrupt stage, and exact pending preview ID. The stage field makes retries of a prior approval stage fail after advancing to a different stage. Reject stale, expired, consumed, or mismatched previews with structured errors. The endpoint does not accept caller-supplied owner identity, and model output cannot invoke it.
