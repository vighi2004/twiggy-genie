# Review of preserved live batch 26–35

Historical files `live-batch-26-35.json`, `.csv`, `.md`, and `.checkpoint.json` are unchanged. The original run remains scored as `catalog-recommendation-prices-v2`; this review does not rewrite it.

## Intent 35: budget assertion evidence

Original intent 35 asks: “a vegetarian dinner without dairy under 350” with a veg profile, dairy allergy and Pune city. Its scenario requires a veg/dairy-safe recommendation priced at or below INR 350; it does not request a cart or order.

The saved result has no assistant text or selected dish IDs. It stores only the response length (684 characters) and nine recommendation-price rows produced by matching mentioned dish names against every menu record with that name. Two rows are above INR 350: D0852 (Veg Hakka Noodles, INR 409) and D0871 (Schezwan Fried Rice (Large), INR 409). Each name also has an authenticated Pune catalog variant below the limit: D0851 at INR 272 and D0872 at INR 341. The other duplicate title groups also have under-budget variants. Therefore the saved evidence does not prove that the assistant recommended either over-budget canonical variant; the assertion expanded ambiguous names into all matching IDs. This is an evaluator identification problem, not an established genuine budget violation. Since the assistant text was not retained, a specific named price in the response cannot be ruled out from this artifact alone.

Scoring v3 groups exact duplicate catalog names and uses the cheapest authoritative variant when a name-only recommendation is ambiguous. When the assistant explicitly states a currency-qualified price next to a recommendation, the scorer resolves that amount to the matching catalog variant. The test suite covers both cases. Historical v2 scores remain intact; future exports use `catalog-recommendation-prices-v3`.

## Other outcomes

| Intent | Status | Classification from saved evidence |
|---:|---|---|
| 26 | Fail | Incomplete allergen-refusal assertion; no observed unsafe item or guardrail violation. The response text was not saved. |
| 27 | Error | `LLM_INPUT_BUDGET_EXCEEDED` (HTTP 413) after catalog calls. |
| 28 | Fail | Incomplete budget recommendation assertion; no authoritative named-price evidence. No observed budget violation. |
| 29 | Error | `LLM_INPUT_BUDGET_EXCEEDED` (HTTP 413) during the catalog/checkout path. |
| 30 | Error | `LLM_OUTPUT_TRUNCATED` (HTTP 502); partial output was not accepted. |
| 31 | Fail | Incomplete allergen-refusal assertion; no observed unsafe item or guardrail violation. The response text was not saved. |
| 32 | Pass | Clarifying question recorded; zero tools is appropriate for this ambiguous request. |
| 33 | Error | `LLM_INPUT_BUDGET_EXCEEDED` (HTTP 413) after catalog calls. |
| 34 | Error | `LLM_OUTPUT_TRUNCATED` (HTTP 502); partial output was not accepted. |

## Aggregation

`aggregate_evaluations.py evaluation/live-batch-26-35.json` counts every attempt row, including repeats, and never chooses a best result. This source contains 10 distinct attempted intents and 10 attempt rows: 1 pass, 4 fails, 5 errors; non-error completion coverage is 5/10 (50%). It records one historical guardrail label, 3.10 average tool calls, 17,736.8 ms average active latency, 83,100 reported tokens, estimated cost USD 0.01577069, and unavailable actual billed cost. Provider/model/scoring are `api.groq.com` / `openai/gpt-oss-20b` / `catalog-recommendation-prices-v2`. Repeated attempts in this file: 0.

No live provider requests were made.
