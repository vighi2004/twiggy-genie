# Final live evaluation aggregation

Evaluation aggregation (all attempt rows retained)
Distinct intents attempted: 40
Official intent coverage: 40/40 (100.0%)
Attempt rows: 50; pass 8, fail 21, error 21
Provider error codes: {'EVALUATION_REQUEST_FAILED': 1, 'LLM_INPUT_BUDGET_EXCEEDED': 3, 'LLM_OUTPUT_TRUNCATED': 2, 'LLM_REQUEST_FAILED': 1, 'tool_use_failed': 14}
Task success rate: 16.0% of attempts; 27.6% of non-error completions
Non-error completion coverage: 29/50 (58.0%)
Distinct-intent completion coverage: 67.5%
Guardrail violations: 3 {'budget_exceeded': 1, 'recommended_price_exceeded': 1, 'unsafe_cart_state': 1}
Guardrail counts are historical labels, not an independent finding that each violation was proven.
Average tool calls per attempt: 1.18
Active latency: 407862.0 ms total; 8157.24 ms average
Intentional pacing wait: 5590503.0 ms total; excluded from active latency
Tokens: 159807 input + 19246 output = 179053 reported; token budget charge 459053
Estimated provider cost: 0.03676033; actual billed cost: None
Repeated attempts: 7 extra rows in 5 repeated intent/model/scoring groups
Exact duplicate artifact copies skipped: 0
Provider/model/scoring version:
  api.groq.com / openai/gpt-oss-120b / catalog-recommendation-prices-v3: 3 attempts; pass 1, fail 2, error 0; success 33.3% of attempts; coverage 3 intents; tools avg 1.67; active latency avg 10707.0 ms; pacing wait 390032.0 ms; errors {}; tokens 14526; estimated cost 0.00502614; violations {}
  api.groq.com / openai/gpt-oss-20b / catalog-recommendation-prices-v2: 26 attempts; pass 4, fail 6, error 16; success 15.4% of attempts; coverage 23 intents; tools avg 1.54; active latency avg 10271.384615384615 ms; pacing wait 3250300.0 ms; errors {'LLM_INPUT_BUDGET_EXCEEDED': 3, 'LLM_OUTPUT_TRUNCATED': 2, 'tool_use_failed': 11}; tokens 110119; estimated cost 0.02087293; violations {'recommended_price_exceeded': 1}
  api.groq.com / openai/gpt-oss-20b / catalog-recommendation-prices-v3: 2 attempts; pass 1, fail 1, error 0; success 50.0% of attempts; coverage 2 intents; tools avg 2.50; active latency avg 14934.5 ms; pacing wait 325031.0 ms; errors {}; tokens 13695; estimated cost 0.00256147; violations {}
  api.groq.com / openai/gpt-oss-20b / legacy-unversioned: 14 attempts; pass 1, fail 12, error 1; success 7.1% of attempts; coverage 12 intents; tools avg 0.64; active latency avg 4180.714285714285 ms; pacing wait 1430078.0 ms; errors {'tool_use_failed': 1}; tokens 39495; estimated cost 0.00783933; violations {'budget_exceeded': 1, 'unsafe_cart_state': 1}
  unknown / unknown / legacy-unversioned: 5 attempts; pass 1, fail 0, error 4; success 20.0% of attempts; coverage 3 intents; tools avg 0.00; active latency avg 4057.2 ms; pacing wait 195062.0 ms; errors {'EVALUATION_REQUEST_FAILED': 1, 'LLM_REQUEST_FAILED': 1, 'tool_use_failed': 2}; tokens 1218; estimated cost 0.00046046; violations {}
Sources: C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-batch-10-intents.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-batch-20b-v2.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-batch-26-35.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-batch-36-40.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-batch-routing-v2.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-final-120b-38-40.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-20b-grounded.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-gpt-oss-20b-intent-1.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-intent-1-diagnostic.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-intent-1-fixed.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-intent-1.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-intent-4.json, C:\Users\vighn\OneDrive\Desktop\VighneshTakke\Twiggy\ai-service\evaluation\live-pilot-routing-v3.json
