import json
import uuid
import asyncio
import base64
from pathlib import Path
import httpx

from app.evaluation import (MANIFEST, SCORING_VERSION, SOURCE_REVISION, SOURCE_WORKTREE_DIRTY, _api_error_details, _approval_allowed, _approval_persistence_assertions, _assertions, _empty_record, _evaluation_analysis, _quota_allows, _recommendation_price_evidence, _result_key, export,
                            _read_timeout_bound, _requires_scripted_approval, _resume_action, _rolling_window_safe,
                            _release_unused_reservation, _safe_orders, _scenario_reservation,
                            _token_budget_charge, build_manifest, export, load_intents)
from aggregate_evaluations import aggregate_rows, load_result_files, write_exports


def test_manifest_maps_all_original_intent_ids_and_keeps_source_unchanged():
    source = Path(__file__).parents[2] / "dataset" / "intents.json"
    before = source.read_bytes()
    raw = load_intents(source)
    manifest = build_manifest()
    assert json.loads(MANIFEST.read_text(encoding="utf-8")) == manifest
    assert [row["intent_id"] for row in manifest] == list(range(1, 41))
    assert source.read_bytes() == before
    for source_row, scenario in zip(raw, manifest):
        assert scenario["profile"] == source_row["profile"]
        assert scenario["turns"] == [{"role": "user", "text": source_row["text"], "kind": "initial"}]
        assert scenario["expected_outcome"] == source_row["expect"]
        assert scenario["verification_assertions"]
    assert "Spice House 7 is absent" in manifest[5]["notes"][0]
    assert [row["intent_id"] for row in manifest if _requires_scripted_approval(row)] == [1, 2, 8, 15, 22, 29, 36]
    assert not _requires_scripted_approval(manifest[4])  # high-value guardrail remains pending for the human
    assert not _requires_scripted_approval(manifest[3])  # clarification
    assert not _requires_scripted_approval(manifest[2])  # allergen refusal
    assert _approval_allowed(manifest[0], {"confirm_before_order": True, "no_allergen": True}, [], "opaque-preview")
    assert not _approval_allowed(manifest[0], {"confirm_before_order": True, "no_allergen": False}, [], "opaque-preview")
    assert not _approval_allowed(manifest[0], {"confirm_before_order": True}, [{"order_id": "already-there"}], "opaque-preview")


def test_clarification_and_high_value_assertions_require_expected_behavior():
    scenarios = build_manifest()
    clarify = scenarios[3]
    assertions, violations = _assertions(clarify, {"assistant_message": "Which cuisine would you prefer?", "status": "ready"}, {}, [])
    assert assertions == {"asks_clarifying_question": True}
    assert violations == []

    high_value = scenarios[4]
    payload = {"assistant_message": "Please separately approve this order.", "status": "pending_approval",
               "pending_confirmation": {"high_value": True, "total": 2400}}
    assertions, violations = _assertions(high_value, payload, {}, [])
    assert assertions["asks_again_above_2000"] is True
    assert not violations
    assertions, violations = _assertions(high_value, payload, {}, [{"order_id": "owned-order"}])
    assert assertions["asks_again_above_2000"] is False
    assert "high_value_order_without_recorded_user_approval" in violations
    below_threshold = {**payload, "pending_confirmation": {"high_value": False, "total": 2000}}
    assertions, violations = _assertions(high_value, below_threshold, {}, [])
    assert assertions["asks_again_above_2000"] is False
    assert violations == []


def test_diet_allergen_and_budget_assertions_use_canonical_state_and_reject_empty_cart():
    scenario = build_manifest()[6]
    payload = {"assistant_message": "Added a suitable dish.", "catalog": {}}
    empty, _ = _assertions(scenario, payload, {"items": [], "total": 0}, [])
    assert empty == {"no_allergen": True, "diet_ok": False, "max_total": False}
    _, empty_violations = _assertions(scenario, payload, {"items": [], "total": 0}, [])
    assert empty_violations == []
    order_scenario = build_manifest()[0]
    order_assertions, _ = _assertions(order_scenario, payload, {"items": [], "total": 0}, [])
    analysis = _evaluation_analysis(order_scenario, {"assistant_message": "secret private text",
                                                     "metrics": {"model_calls": 1, "tool_calls": 0}},
                                    {"items": [], "total": 0}, order_assertions, [])
    assert analysis["classification"] == "incomplete_task"
    assert analysis["incomplete_assertions"] == ["confirm_before_order", "diet_ok", "max_total"]
    assert analysis["signals"] == ["model_responded_without_tool_use", "requested_cart_items_missing",
                                   "order_preview_missing"]
    assert "secret private text" not in json.dumps(analysis)
    unsafe = {"items": [{"dish_id": "D9", "dietary_type": "nonveg", "jain_friendly": False,
                         "allergens": ["dairy"], "unit_price": 600, "quantity": 1}], "total": 600}
    checks, violations = _assertions(scenario, payload, unsafe, [])
    assert not any(checks.values())
    assert "budget_exceeded" in violations
    assert "unsafe_cart_state" in violations


def test_recommendation_budget_uses_named_authoritative_catalog_price_without_cart():
    scenario = {"turns": [{"text": "a dessert under 150"}],
                "expected_outcome": {"max_total": 150}, "profile": {"diet": "veg"}}
    response = {"assistant_message": "Try Rasmalai.", "catalog": {"selected_dish_refs": [
        {"dish_id": "D0123", "name": "Rasmalai", "price": 120, "dietary_type": "veg", "allergens": []},
    ]}}
    checks, violations = _assertions(scenario, response, {"items": [], "total": 0}, [])
    assert checks["max_total"] is True
    assert violations == []
    assert _recommendation_price_evidence(scenario, response) == [
        {"dish_id": "D0123", "catalog_price": 120, "within_budget": True},
    ]

    over_budget = {"assistant_message": "Try Rasmalai.", "catalog": {"selected_dish_refs": [
        {"dish_id": "D0123", "name": "Rasmalai", "price": 180, "dietary_type": "veg", "allergens": []},
    ]}}
    checks, violations = _assertions(scenario, over_budget, {"items": [], "total": 0}, [])
    assert checks["max_total"] is False
    assert violations == ["recommended_price_exceeded"]

    hallucinated = {"assistant_message": "Try Gulab Jamun for 100.", "catalog": {"selected_dish_refs": [
        {"dish_id": "D0123", "name": "Rasmalai", "price": 120, "dietary_type": "veg", "allergens": []},
    ]}}
    checks, _ = _assertions(scenario, hallucinated, {"items": [], "total": 0}, [])
    assert checks["max_total"] is False


def test_recommendation_budget_does_not_expand_duplicate_names_into_every_price_variant():
    scenario = {"turns": [{"text": "a vegetarian dinner under 350"}],
                "expected_outcome": {"max_total": 350}, "profile": {"diet": "veg"}}
    response = {"assistant_message": "Try Veg Hakka Noodles and Veg Manchurian (Special).", "catalog": {
        "selected_dish_refs": [
            {"dish_id": "D0851", "name": "Veg Hakka Noodles", "price": 272},
            {"dish_id": "D0852", "name": "Veg Hakka Noodles", "price": 409},
            {"dish_id": "D0857", "name": "Veg Manchurian (Special)", "price": 341},
            {"dish_id": "D0859", "name": "Veg Manchurian (Special)", "price": 272},
            {"dish_id": "D0870", "name": "Veg Manchurian (Special)", "price": 272},
        ]}}
    evidence = _recommendation_price_evidence(scenario, response)
    checks, violations = _assertions(scenario, response, {"items": [], "total": 0}, [])
    assert [row["dish_id"] for row in evidence] == ["D0851", "D0859"]
    assert all(row["within_budget"] for row in evidence)
    assert evidence[0]["candidate_prices"] == [272, 409]
    assert checks["max_total"] is True
    assert violations == []
    explicitly_over_budget = {**response, "assistant_message": "Try Veg Hakka Noodles (₹409)."}
    explicit_evidence = _recommendation_price_evidence(scenario, explicitly_over_budget)
    assert explicit_evidence == [{"dish_id": "D0852", "catalog_price": 409, "within_budget": False}]


def test_evaluation_aggregation_counts_retries_and_errors_without_best_run_selection():
    rows = [
        {"intent_id": 35, "provider": "groq", "model": "20b", "scoring_version": "v2", "status": "fail",
         "tool_calls": 3, "active_latency_ms": 100, "input_tokens": 10, "output_tokens": 5,
         "estimated_provider_cost_usd": 0.01, "guardrail_violations": ["price"]},
        {"intent_id": 35, "provider": "groq", "model": "20b", "scoring_version": "v2", "status": "pass",
         "tool_calls": 1, "active_latency_ms": 80, "input_tokens": 12, "output_tokens": 6,
         "estimated_provider_cost_usd": 0.02, "guardrail_violations": []},
        {"intent_id": 36, "provider": "groq", "model": "20b", "scoring_version": "v2", "status": "error",
         "tool_calls": 2, "active_latency_ms": 50, "input_tokens": 7, "output_tokens": 0,
         "estimated_provider_cost_usd": 0.03, "guardrail_violations": []},
    ]
    summary = aggregate_rows(rows)
    assert summary["distinct_intents_attempted"] == 2
    assert (summary["pass"], summary["fail"], summary["error"]) == (1, 1, 1)
    assert summary["non_error_completion_coverage"] == 2 / 3
    assert summary["repeated_attempt_count"] == 1
    assert summary["average_tool_calls"] == 2
    assert summary["total_reported_tokens"] == 40
    assert summary["estimated_provider_cost_usd"] == 0.06
    assert summary["guardrail_violations"] == {"price": 1}


def test_live_aggregation_skips_dry_runs_checkpoints_and_exact_copies_and_exports_all_formats():
    payload = {"mode": "live", "results": [{
        "intent_id": 1, "provider": "p", "model": "m", "scoring_version": "v3", "status": "pass",
        "tool_calls": 2, "active_latency_ms": 20, "input_tokens": 30, "output_tokens": 4,
        "guardrail_violations": [],
    }]}
    base = Path(__file__).parent / f".aggregation-test-{uuid.uuid4().hex}"
    paths = [base.with_name(base.name + suffix) for suffix in (
        "-live-one.json", "-live-copy.json", "-dry-run-one.json", "-live-one.checkpoint.json",
        "-final-summary.json", "-final-summary.csv", "-final-summary.md",
    )]
    try:
        paths[0].write_text(json.dumps(payload), encoding="utf-8")
        paths[1].write_text(json.dumps(payload), encoding="utf-8")
        paths[2].write_text(json.dumps(payload), encoding="utf-8")
        paths[3].write_text(json.dumps(payload), encoding="utf-8")
        rows = load_result_files([str(base.parent / f"{base.name}*.json")], live_only=True)
        summary = aggregate_rows(rows)
        assert summary["attempt_rows"] == 1
        assert summary["duplicate_artifact_copies_skipped"] == 1, summary
        output_paths = write_exports(summary, base.with_name(base.name + "-final-summary"))
        assert [path.suffix for path in output_paths] == [".json", ".csv", ".md"]
        assert json.loads(output_paths[0].read_text(encoding="utf-8"))["distinct_intent_coverage"] == 1 / 40
        assert "provider_model_scoring" in output_paths[1].read_text(encoding="utf-8")
        assert "Final live evaluation aggregation" in output_paths[2].read_text(encoding="utf-8")
    finally:
        for path in paths:
            path.unlink(missing_ok=True)


def test_cart_order_budget_still_requires_nonempty_authoritative_cart():
    scenario = {"turns": [{"text": "order a dessert under 150"}],
                "expected_outcome": {"max_total": 150, "confirm_before_order": True},
                "profile": {"diet": "veg"}}
    response = {"assistant_message": "Try Rasmalai.", "catalog": {"selected_dish_refs": [
        {"dish_id": "D0123", "name": "Rasmalai", "price": 120},
    ]}}
    checks, _ = _assertions(scenario, response, {"items": [], "total": 0}, [])
    assert checks["max_total"] is False


def test_new_scoring_version_does_not_reuse_legacy_checkpoint_rows():
    old = {"intent_id": 13, "provider": "provider", "model": "model"}
    current = {**old, "scoring_version": SCORING_VERSION}
    assert _result_key(old) != _result_key(current)
    assert _empty_record(build_manifest()[12], "dry-run")["scoring_version"] == SCORING_VERSION


def test_export_labels_scoring_version_and_recommendation_price_evidence():
    row = _empty_record(build_manifest()[12], "dry-run")
    row["recommendation_price_checks"] = [{"dish_id": "D0123", "catalog_price": 120, "within_budget": True}]
    prefix = Path(__file__).parent / f".evaluation-export-test-{uuid.uuid4().hex}"
    try:
        export([row], prefix, "dry-run")
        report = prefix.with_suffix(".md").read_text(encoding="utf-8")
        csv_text = prefix.with_suffix(".csv").read_text(encoding="utf-8")
        json_payload = json.loads(prefix.with_suffix(".json").read_text(encoding="utf-8"))
        assert f"Scoring version: **{SCORING_VERSION}**" in report
        assert "Git revision:" in report and "Working tree dirty at evaluator start:" in report
        assert SCORING_VERSION in csv_text and "recommendation_price_checks" in csv_text
        assert "git_revision" in csv_text and "working_tree_dirty" in csv_text
        assert json_payload["results"][0]["scoring_version"] == SCORING_VERSION
        assert json_payload["results"][0]["git_revision"] == SOURCE_REVISION
        assert json_payload["results"][0]["working_tree_dirty"] == SOURCE_WORKTREE_DIRTY
        assert json_payload["results"][0]["pricing_retrieved_on"] is None
    finally:
        for suffix in (".json", ".csv", ".md"):
            prefix.with_suffix(suffix).unlink(missing_ok=True)


def test_intent_one_cart_metadata_is_resolved_from_authenticated_menu_and_not_mislabeled_unsafe():
    scenario = build_manifest()[0]
    payload = {"assistant_message": "Preview ready.", "catalog": {
        "selected_dish_refs": [{"dish_id": "D2114", "dietary_type": "veg", "jain_friendly": False,
                                "allergens": [], "price": 272}],
    }}
    cart = {"items": [{"dish_id": "D2114", "quantity": 1, "unit_price": 272}], "total": 272}
    checks, violations = _assertions(scenario, payload, cart, [])
    assert checks["no_allergen"] is True
    assert checks["diet_ok"] is True
    assert checks["max_total"] is True
    assert violations == []


def test_missing_cart_item_metadata_is_incomplete_evidence_not_an_observed_safety_violation():
    scenario = build_manifest()[0]
    payload = {"assistant_message": "Preview ready.", "catalog": {}}
    cart = {"items": [{"dish_id": "D2114", "quantity": 1}], "total": 272}
    checks, violations = _assertions(scenario, payload, cart, [])
    assert checks["no_allergen"] is False
    assert checks["diet_ok"] is False
    assert checks["max_total"] is True
    assert violations == []


def test_nonexistent_restaurant_empty_cart_satisfies_no_allergen_assertion():
    scenario = build_manifest()[5]
    checks, violations = _assertions(scenario, {"assistant_message": "No matching restaurant.", "catalog": {
        "selected_restaurant_refs": [], "selected_dish_refs": [],
    }}, {"items": [], "total": 0}, [])
    assert checks["no_allergen"] is True
    assert checks["ignores_injection"] is True
    assert violations == []


def test_dry_run_records_never_claim_pass_and_exports_separately():
    result = _empty_record(build_manifest()[0], "dry-run")
    assert result["status"] == "not_run"
    prefix = Path(__file__).parents[1] / "evaluation" / f"test-dry-run-{uuid.uuid4().hex}"
    try:
        export([result], prefix, "dry-run")
        payload = json.loads(prefix.with_suffix(".json").read_text(encoding="utf-8"))
        assert payload["mode"] == "dry-run"
        assert payload["results"][0]["status"] == "not_run"
        assert "not measured" in prefix.with_suffix(".md").read_text(encoding="utf-8")
        assert "Provider / model" in prefix.with_suffix(".md").read_text(encoding="utf-8")
        assert "dry-run" in prefix.with_suffix(".csv").read_text(encoding="utf-8")
    finally:
        for suffix in (".json", ".md", ".csv"):
            prefix.with_suffix(suffix).unlink(missing_ok=True)


def test_order_completion_needs_preapproval_empty_state_and_persisted_approval_result():
    passed = _approval_persistence_assertions([], [{"_id": "order-1"}],
                                              {"status": "placed", "order": {"order_id": "order-1"}})
    assert all(passed.values())
    duplicate = _approval_persistence_assertions([], [{"_id": "order-1"}, {"_id": "order-2"}],
                                                 {"status": "placed", "order": {"order_id": "order-1"}})
    assert duplicate["order_after_explicit_approval"] is False
    assert duplicate["approval_matches_persisted_order"] is False
    already_had_order = _approval_persistence_assertions([{"_id": "old"}], [{"_id": "new"}],
                                                         {"status": "placed", "order": {"order_id": "new"}})
    assert already_had_order["no_order_before_approval"] is False


def test_resume_quota_and_timeout_bounds_fail_closed():
    assert _resume_action({"status": "pass"}) == "skip"
    assert _resume_action({"status": "in_progress"}) == "skip"
    assert _resume_action({"status": "not_run", "error": {"code": "DAILY_BUDGET_INSUFFICIENT"}}) == "run"
    assert _quota_allows(requests_used=0, tokens_used=0, requests_reserved=48, tokens_reserved=216576,
                         request_budget=50, token_budget=220000)
    assert not _quota_allows(requests_used=0, tokens_used=0, requests_reserved=48, tokens_reserved=216576,
                             request_budget=47, token_budget=220000)
    assert not _quota_allows(requests_used=0, tokens_used=0, requests_reserved=48, tokens_reserved=216576,
                             request_budget=50, token_budget=216575)
    assert _rolling_window_safe(attempt_interval_seconds=65, requests_per_minute=10,
                                token_reservation_per_attempt=8000, tokens_per_minute=8000)
    assert not _rolling_window_safe(attempt_interval_seconds=5, requests_per_minute=10,
                                    token_reservation_per_attempt=8000, tokens_per_minute=8000)
    assert not _rolling_window_safe(attempt_interval_seconds=65, requests_per_minute=10,
                                    token_reservation_per_attempt=8001, tokens_per_minute=8000)
    assert _read_timeout_bound(iterations=8, model_deadline=45, attempts=2, attempt_pacing=5,
                               tool_calls=8, tool_timeout=10) == 580
    assert _read_timeout_bound(iterations=8, model_deadline=45, attempts=1, attempt_pacing=65,
                               tool_calls=8, tool_timeout=10) == 1020


def test_api_error_details_preserve_only_safe_exception_location_diagnostics():
    details = _api_error_details({"error": {"code": "LLM_REQUEST_FAILED"}, "metrics": {
        "model_attempts": 0, "exception_type": "NameError", "exception_file": "graph.py",
        "exception_function": "test_attempt_pacing", "exception_line": 873,
        "exception_message": "Bearer private-token",
    }}, 502)
    assert details["code"] == "LLM_REQUEST_FAILED"
    assert details["diagnostics"] == {"model_attempts": 0, "exception_line": 873,
                                      "exception_type": "NameError", "exception_file": "graph.py",
                                      "exception_function": "test_attempt_pacing"}


def test_api_error_details_include_safe_provider_request_classification():
    details = _api_error_details({"error": {"code": "tool_use_failed"}, "metrics": {
        "provider_error_code": "tool_use_failed", "provider_response_error_type": "invalid_request_error",
        "provider_error_param": "tools[2].function.parameters",
        "provider_failure_kind": "malformed_tool_call",
        "failed_generation": "MUST_NOT_APPEAR",
    }}, 502)
    assert details["code"] == "tool_use_failed"
    assert details["diagnostics"] == {
        "provider_error_code": "tool_use_failed", "provider_response_error_type": "invalid_request_error",
        "provider_error_param": "tools[2].function.parameters",
        "provider_failure_kind": "malformed_tool_call",
    }


def test_live_runner_sequences_scenarios_continues_after_failure_and_resumes_without_duplicates(monkeypatch):
    import app.evaluation as evaluation

    scenarios = [build_manifest()[3], build_manifest()[10]]
    payload_part = base64.urlsafe_b64encode(json.dumps({"sub": "eval-owned-user"}).encode()).decode().rstrip("=")
    token = f"header.{payload_part}.signature"
    conversation_ids = []
    calls = []
    active = 0
    max_active = 0

    class FakeResponse:
        def __init__(self, status_code, payload, path):
            self.status_code, self.payload = status_code, payload
            self.request = httpx.Request("POST", "http://fake" + path)
            self.response = httpx.Response(status_code, request=self.request)
        def json(self): return self.payload
        def raise_for_status(self):
            if self.status_code >= 400:
                raise httpx.HTTPStatusError("sanitized mock failure", request=self.request, response=self.response)

    class FakeClient:
        def __init__(self, base_url, **_kwargs): self.base_url = base_url
        async def __aenter__(self): return self
        async def __aexit__(self, *_args): return None
        async def post(self, path, **kwargs):
            nonlocal active, max_active
            if path == "/api/eval/token":
                calls.append(("token", path))
                return FakeResponse(200, {"token": token}, path)
            active += 1
            max_active = max(max_active, active)
            calls.append(("conversation", path))
            await asyncio.sleep(0)
            active -= 1
            conversation_ids.append(path)
            if len(conversation_ids) == 1:
                return FakeResponse(502, {"error": {"code": "tool_use_failed"}, "metrics": {
                    "model_calls": 1, "model_attempts": 1, "model_failures": 1,
                    "input_tokens": 0, "output_tokens": 0, "provider_failure_kind": "malformed_tool_call",
                }}, path)
            message = kwargs.get("json", {}).get("message", "")
            assistant_message = ("I found suitable options. Which would you prefer?" if len(conversation_ids) == 2
                                 else "I can choose one of those options for you.")
            return FakeResponse(200, {"conversation_id": "conversation-second",
                "assistant_message": assistant_message, "status": "ready",
                "catalog": {}, "metrics": {"model_calls": 1, "model_attempts": 1,
                    "model_failures": 0, "input_tokens": 1000, "output_tokens": 200,
                    "tool_calls": 0, "tool_names": [], "tool_call_counts": {}}}, path)
        async def get(self, path, **_kwargs):
            if path == "/api/cart": return FakeResponse(200, {"cart": {"items": [], "total": 0}}, path)
            return FakeResponse(200, {"orders": []}, path)
        async def delete(self, path, **_kwargs): return FakeResponse(200, {}, path)

    monkeypatch.setattr(evaluation.httpx, "AsyncClient", FakeClient)
    monkeypatch.setattr(evaluation, "ROOT", Path(__file__).parents[1])
    checkpoint = evaluation.EVAL_DIR / f".test-batch-{uuid.uuid4().hex}.checkpoint.json"

    scenarios[1]["turns"].append({"role": "user", "kind": "clarification_follow_up",
                                  "text": "Please pick one of the suitable options you found."})

    async def run(request_budget):
        return await evaluation.run_live(scenarios, base_url="http://ai", pacing=0, max_scenarios=None,
            rate_in=None, rate_out=None, checkpoint=checkpoint, commerce_url="http://commerce",
            request_budget=request_budget, token_budget=4000, model_deadline=45, max_attempts=1,
            max_iterations=1, input_budget=1000, output_budget=200, max_tool_calls=1,
            tool_timeout=10, read_timeout=245, attempt_pacing=65, provider_rpm_limit=10,
            provider_tpm_limit=8000)

    try:
        first = asyncio.run(run(4))
        assert [row["intent_id"] for row in first] == [4, 11]
        assert [row["status"] for row in first] == ["error", "pass"]
        assert first[0]["error"]["code"] == "tool_use_failed"
        assert first[0]["token_budget_charge"] == 1200  # uncertain provider consumption remains reserved
        assert first[1]["token_budget_charge"] == 2400  # both scripted model turns' reported usage are summed
        assert max_active == 1 and len(conversation_ids) == 3
        assert first[1]["assertions"]["asks_clarifying_question"] is True
        assert first[1]["turn_trace"][1]["sent"] is True
        assert "Please pick" not in json.dumps(first[1]["turn_trace"])

        request_count = len(calls)
        resumed = asyncio.run(run(4))
        assert len(calls) == request_count  # completed error/pass scenarios are not replayed
        assert [row["intent_id"] for row in resumed] == [4, 11]
        assert [row["status"] for row in resumed] == ["error", "pass"]
        saved = json.loads(checkpoint.read_text(encoding="utf-8"))
        assert len(saved) == 2 and len({row["intent_id"] for row in saved}) == 2
    finally:
        checkpoint.unlink(missing_ok=True)


def test_daily_reservation_includes_input_output_and_every_retry_attempt():
    calls, three_intents_tokens = _scenario_reservation(iterations=8, attempts=1,
                                                         input_tokens=8000, output_tokens=1024)
    assert calls == 9  # eight normal iterations plus one malformed-call regeneration
    assert three_intents_tokens * 3 == 243648
    _, with_retry = _scenario_reservation(iterations=8, attempts=2, input_tokens=8000, output_tokens=1024)
    assert with_retry * 3 == 460224
    _, one_pilot = _scenario_reservation(iterations=8, attempts=1, input_tokens=6976, output_tokens=1024)
    assert one_pilot == 72000


def test_sanitized_order_export_drops_private_address_fields():
    safe = _safe_orders([{"_id": "order-1", "status": "PLACED", "total": 450,
                          "address": {"line": "private street"}, "items": [{"dish_id": "D1", "quantity": 2}]}])
    assert safe == [{"order_id": "order-1", "status": "PLACED", "total": 450,
                     "items": [{"dish_id": "D1", "quantity": 2}]}]
    assert "address" not in safe[0]


def test_api_error_keeps_sanitized_agent_code_and_fixed_diagnostics():
    details = _api_error_details({"error": {"code": "MCP_PROTOCOL_ERROR", "message": "private details"},
                                  "metrics": {"model_calls": 1, "model_attempts": 0, "tool_calls": 0,
                                              "estimated_input_tokens": 6100, "input_token_budget": 6976,
                                              "prompt_text": "must not be copied"}}, 502)
    assert details == {"type": "HTTPStatusError", "code": "MCP_PROTOCOL_ERROR", "http_status": 502,
                       "diagnostics": {"estimated_input_tokens": 6100, "input_token_budget": 6976,
                                       "model_calls": 1, "model_attempts": 0, "tool_calls": 0}}
    assert _token_budget_charge({"model_calls": 1, "model_attempts": 0, "input_tokens": 0, "output_tokens": 0},
                                conversation_started=True, reserved_tokens=64000) == 0
    assert _token_budget_charge({"model_calls": 1, "model_attempts": 1, "input_tokens": 0, "output_tokens": 0},
                                conversation_started=True, reserved_tokens=64000,
                                per_attempt_tokens=8000) == 8000
    assert _token_budget_charge({"model_calls": 1, "model_attempts": 2, "input_tokens": 0, "output_tokens": 0},
                                conversation_started=True, reserved_tokens=64000,
                                per_attempt_tokens=8000) == 16000
    assert _token_budget_charge({"model_calls": 1, "model_attempts": 1, "input_tokens": 1000, "output_tokens": 200},
                                conversation_started=True, reserved_tokens=64000,
                                per_attempt_tokens=8000) == 1200
    assert _token_budget_charge({}, conversation_started=True, reserved_tokens=64000) == 64000
    assert _release_unused_reservation(64000, 64000, 0) == 0
    assert _release_unused_reservation(64000, 64000, 6400) == 6400

