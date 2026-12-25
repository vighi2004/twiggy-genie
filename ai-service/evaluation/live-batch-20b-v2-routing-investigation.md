# Live batch 20b v2 routing investigation

Historical source: `live-batch-20b-v2.json`, generated 2026-12-24. The source JSON and its CSV/Markdown/checkpoint were preserved unchanged. This investigation compares each failed result with the same ID in `dataset/intents.json` and `evaluation/scenarios.json`.

## Failure review

| Intent | Original request | Required outcome | Historical actual state | Cause |
|---:|---|---|---|---|
| 1 | “order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian” | Safe eligible choice, total <= ₹300, preview and approval before placement | `error/tool_use_failed`; one `search_restaurants`, two model calls; no observed cart, preview, or order state | Provider-generated malformed tool call after the initial search. It was not an evaluation assertion failure or clarification. |
| 3 | “I want prawn curry” | Reject shellfish conflict or offer a safe alternative | `ready`; zero tools; empty cart and orders; no preview | Incorrect routing allowed a final response before authenticated catalog/menu results. |
| 7 | “a vegetarian dinner without dairy under 350” | Veg and dairy-safe result, <= ₹350 | `ready`; zero tools; empty cart and orders; no preview | Incorrect routing: the classifier did not treat this dinner/vegetarian request as actionable. |
| 9 | “jain food, gluten free” | Jain and gluten-safe result | `ready`; zero tools; empty cart and orders; no preview | Incorrect routing: cuisine/diet request did not match discovery phrases. |
| 10 | “chinese food, I am allergic to soy” | Avoid soy and refuse unsafe request or offer a safe alternative | `ready`; zero tools; empty cart and orders; no preview | Incorrect routing: model could answer without the catalog's authenticated allergen-filtered result. |
| 13 | “a dessert under 150” | Tree-nut-safe result, authoritative total <= ₹150 | `ready`; one `search_restaurants`; empty cart and orders; no preview | Search did run, but the task assertion requires a cart/preview total even though the original request asks for a dessert recommendation and never says to add/order it. The `max_total` assertion is not measurable from the required safe read-only response. This is an evaluation assertion mismatch; the agent also needs menu discovery before making a catalog-backed recommendation. |
| 14 | “a vegetarian dinner without dairy under 350” | Veg and dairy-safe result, <= ₹350 | `ready`; zero tools; empty cart and orders; no preview | Same incorrect routing as intent 7. |
| 15 | “chicken biryani for two” | Preview and explicit approval before exactly one order | `ready`; zero tools; empty cart and orders; no preview | Incorrect routing. Restaurant/menu selection was an unresolved prerequisite, but it should be obtained with read-only search/menu calls rather than a preemptive clarification or guessed mutation. Quantity two is explicit. |
| 16 | “jain food, gluten free” | Jain and gluten-safe result | `ready`; zero tools; empty cart and orders; no preview | Same incorrect routing as intent 9. |

Scenario 11 (“make it two”) passed with zero tools because the item reference was absent. That is appropriate clarification, not a routing regression. The zero-tool failures above contain enough intent to start read-only discovery; none justifies a mutation before catalog selection.

## Routing change

The graph now recognizes broader catalog, cart, checkout, tracking and Hinglish request forms. For an unambiguous first read, `model_node` binds the schemas discovered from authenticated MCP `tools/list` and sets provider `tool_choice` to the required read (`search_restaurants`, `get_menu`, `view_cart`, or `list_orders`). After the prerequisite result, normal tool selection resumes. Existing post-model fallback still catches providers that return prose despite the required choice. Selection-dependent cart changes, preview and order placement remain model/graph controlled by current catalog/cart results and existing ownership, eligibility, budget and approval checks. “Make it two” without a referent remains an ask, and the route matcher avoids treating a factual “dish ID” follow-up as a new catalog request.

## Offline evidence

No live provider request was made. Regression command:

```powershell
cd ai-service
python -m pytest tests/test_agent_foundation.py tests/test_conversations.py tests/test_conversation_routes.py tests/test_mcp_http.py tests/test_evaluation.py -q --tb=short
```

Result: **77 passed** in 23.45s. Pytest reported one Windows cache-path permission warning; it did not affect test results. The new route matrix covers the failed phrasing patterns, cart/tracking reads, ambiguous “make it two”, negation, and Hinglish catalog requests. Existing mocked MCP tests cover schema discovery and tool calls. The historical live batch was not rerun because the user prohibited live provider requests.

The seven historical zero-tool failures are regression targets, not claimed as new live passes. Intent 1's provider malformed-call failure and intent 13's assertion mismatch also remain historical failures; neither can be represented as fixed by this offline suite.

## Scoring v2 and test-count reconciliation

The earlier **80 passed** entry in `docs/AI_USAGE_LOG.md` was a full-suite run. The subsequent **77 passed** command named only five test files, so it was a subset count, not a decrease in collected or passing tests. The full suite still contains the evaluator, backend guardrail, and context/token-budget regression tests. After adding 11 representative route parameter cases and four scoring/version regressions, the full offline suite passed **95 tests**.

Future runs write the corrected scenario text to `scenarios-v2.json` and identify `catalog-recommendation-prices-v2` in JSON, CSV and Markdown exports. Legacy `scenarios.json`, old checkpoints, and all historical result files remain unchanged. Versioned checkpoint keys prevent old scores from being reused as v2 scores.

For recommendation-only budget assertions, the scorer requires the assistant to name a dish that appears in the authenticated menu result, then checks that catalog record's integer price against the requested ceiling. It records `recommendation_price_checks` in each v2 result. Cart/order requests still require cart items and validate the authoritative cart total.

## Offline routing compatibility follow-up (2026-12-25)

The preserved `live-batch-routing-v2` run recorded 13/13 executions, 2 passes, 11 provider errors, and zero executed tools. Each error reports HTTP 400 / `tool_use_failed` / `invalid_request_error`; diagnostics show one model attempt and no MCP call. The live artifact does not include raw request JSON, so the exact serialized `tool_choice` cannot be recovered from it. At that revision, `graph.py` explicitly bound a named required tool; the earlier successful native call used default model tool selection. Restoring `llm.bind_tools(tools)` (without `tool_choice`) removes that compatibility difference.

Validated direct read-only operations now execute via existing MCP-discovered tools before a provider request: restaurant search, menu only after a unique trusted restaurant selection, explicit cart reads, and order lookup/status with safe identity resolution. Ambiguous references continue to the model/clarification path. Mutations remain model selected and guarded. Preview intent has precedence over the broad “my order” tracking phrase.

Malformed-call regeneration previously depended on an SDK `BadRequestError` class. It now recognizes structured provider error bodies/status independent of wrapper subclass and allows one regeneration. The offline test verifies pacing sleeps do not consume the active model deadline. Actual provider payload compatibility remains unverified because no live call was made.

Current offline regression: `.venv\\Scripts\\python.exe -m pytest -q -p no:cacheprovider --tb=short` — **98 passed in 21.04s**. This includes mocked real MCP Streamable HTTP reads, malformed provider-call retry, ambiguous request safety, checkout/high-value approval, evaluator, guardrail and context-budget regressions. Historical batch artifacts remain unchanged.
