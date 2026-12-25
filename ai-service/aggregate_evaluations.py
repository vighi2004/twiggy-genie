"""Aggregate preserved evaluation JSON files without dropping repeated runs."""

from __future__ import annotations

import argparse
import csv
import glob
import hashlib
import io
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any


ATTEMPT_STATUSES = {"pass", "fail", "error"}


def _result_rows(path: Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    if isinstance(payload, dict) and isinstance(payload.get("results"), list):
        results = payload["results"]
    elif isinstance(payload, list):
        results = payload
    elif isinstance(payload, dict) and "intent_id" in payload:
        results = [payload]
    else:
        raise ValueError(f"{path} does not contain evaluation result rows")
    if any(not isinstance(row, dict) for row in results):
        raise ValueError(f"{path} contains a non-object result row")
    return [{**row, "_source_file": str(path)} for row in results]


def load_result_files(patterns: list[str], *, live_only: bool = False) -> list[dict[str, Any]]:
    paths: list[Path] = []
    for pattern in patterns:
        matches = sorted(glob.glob(pattern, recursive=True))
        paths.extend(Path(match) for match in matches if Path(match).is_file())
    # A file matched by multiple input patterns is still one source, not another attempt.
    unique_paths = list(dict.fromkeys(path.resolve() for path in paths))
    if not unique_paths:
        raise FileNotFoundError("No evaluation JSON files matched the supplied paths/patterns.")
    rows = []
    seen_hashes: set[str] = set()
    duplicate_paths: list[str] = []
    for path in unique_paths:
        if "checkpoint" in path.name.casefold() or "dry-run" in path.name.casefold():
            continue
        file_hash = hashlib.sha256(path.read_bytes()).hexdigest()
        if file_hash in seen_hashes:
            duplicate_paths.append(str(path))
            continue
        parsed = json.loads(path.read_text(encoding="utf-8-sig"))
        if live_only and (not isinstance(parsed, dict) or str(parsed.get("mode", "")).casefold() != "live"):
            continue
        seen_hashes.add(file_hash)
        file_rows = _result_rows(path)
        if file_rows:
            file_rows[0]["_duplicate_artifact_copies_skipped"] = 0
            rows.extend(file_rows)
    if duplicate_paths and rows:
        rows[0]["_duplicate_artifact_copies_skipped"] = len(duplicate_paths)
        rows[0]["_duplicate_artifact_copy_paths_skipped"] = duplicate_paths
    return rows


def _attempt_key(row: dict[str, Any]) -> tuple[str, str, str, str]:
    return (str(row.get("intent_id", "unknown")), str(row.get("provider", "unknown")),
            str(row.get("model", "unknown")), str(row.get("scoring_version", "legacy-unversioned")))


def aggregate_rows(rows: list[dict[str, Any]], *, expected_intents: int = 40) -> dict[str, Any]:
    attempts = [row for row in rows if str(row.get("status", "")).casefold() in ATTEMPT_STATUSES]
    intent_ids = {str(row.get("intent_id", "unknown")) for row in attempts}
    status_counts = Counter(str(row.get("status", "")).casefold() for row in attempts)
    error_codes = Counter(str((row.get("error") or {}).get("code", "unspecified"))
                          for row in attempts if str(row.get("status", "")).casefold() == "error")
    key_counts = Counter(_attempt_key(row) for row in attempts)
    repeated = [{"intent_id": key[0], "provider": key[1], "model": key[2], "scoring_version": key[3],
                 "attempts": count}
                for key, count in sorted(key_counts.items()) if count > 1]
    completed_ids = {str(row.get("intent_id", "unknown")) for row in attempts
                     if str(row.get("status", "")).casefold() in {"pass", "fail"}}
    passed_ids = {str(row.get("intent_id", "unknown")) for row in attempts
                  if str(row.get("status", "")).casefold() == "pass"}
    violation_counts: Counter[str] = Counter()
    for row in attempts:
        violations = row.get("guardrail_violations", [])
        if isinstance(violations, list):
            violation_counts.update(str(item) for item in violations)
    tool_counts = [float(row.get("tool_calls", 0) or 0) for row in attempts]
    latencies = [float(row["active_latency_ms"]) for row in attempts
                 if isinstance(row.get("active_latency_ms"), (int, float))]
    pacing_waits = [float(row["pacing_wait_ms"]) for row in attempts
                    if isinstance(row.get("pacing_wait_ms"), (int, float))]
    input_tokens = sum(int(row.get("input_tokens", 0) or 0) for row in attempts)
    output_tokens = sum(int(row.get("output_tokens", 0) or 0) for row in attempts)
    estimated_costs = [float(row["estimated_provider_cost_usd"]) for row in attempts
                       if isinstance(row.get("estimated_provider_cost_usd"), (int, float))]
    actual_costs = [float(row["actual_billed_cost_usd"]) for row in attempts
                    if isinstance(row.get("actual_billed_cost_usd"), (int, float))]

    groups: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in attempts:
        groups[(str(row.get("provider", "unknown")), str(row.get("model", "unknown")),
                str(row.get("scoring_version", "legacy-unversioned")))].append(row)
    group_summaries = []
    for (provider, model, scoring_version), group in sorted(groups.items()):
        group_counts = Counter(str(row.get("status", "")).casefold() for row in group)
        group_error_codes = Counter(str((row.get("error") or {}).get("code", "unspecified"))
                                    for row in group if str(row.get("status", "")).casefold() == "error")
        group_intents = {str(row.get("intent_id", "unknown")) for row in group}
        group_completed = {str(row.get("intent_id", "unknown")) for row in group
                           if str(row.get("status", "")).casefold() in {"pass", "fail"}}
        group_tools = [float(row.get("tool_calls", 0) or 0) for row in group]
        group_latencies = [float(row["active_latency_ms"]) for row in group
                           if isinstance(row.get("active_latency_ms"), (int, float))]
        group_pacing = [float(row["pacing_wait_ms"]) for row in group
                        if isinstance(row.get("pacing_wait_ms"), (int, float))]
        group_costs = [float(row["estimated_provider_cost_usd"]) for row in group
                       if isinstance(row.get("estimated_provider_cost_usd"), (int, float))]
        group_violations: Counter[str] = Counter()
        for row in group:
            violations = row.get("guardrail_violations", [])
            if isinstance(violations, list):
                group_violations.update(str(item) for item in violations)
        group_non_errors = group_counts["pass"] + group_counts["fail"]
        group_summaries.append({
            "provider": provider, "model": model, "scoring_version": scoring_version,
            "attempts": len(group), "distinct_intents_attempted": len(group_intents),
            "non_error_completion_coverage": len(group_completed) / len(group) if group else 0.0,
            "distinct_intent_completion_coverage": len(group_completed) / len(group_intents) if group_intents else 0.0,
            "pass": group_counts["pass"], "fail": group_counts["fail"], "error": group_counts["error"],
            "error_codes": dict(sorted(group_error_codes.items())),
            "task_success_rate_all_attempts": group_counts["pass"] / len(group) if group else 0.0,
            "task_success_rate_non_error_completions": group_counts["pass"] / group_non_errors if group_non_errors else None,
            "average_tool_calls": sum(group_tools) / len(group_tools) if group_tools else 0.0,
            "active_latency_ms_average": sum(group_latencies) / len(group_latencies) if group_latencies else None,
            "pacing_wait_ms_total": sum(group_pacing),
            "input_tokens": sum(int(row.get("input_tokens", 0) or 0) for row in group),
            "output_tokens": sum(int(row.get("output_tokens", 0) or 0) for row in group),
            "estimated_provider_cost_usd": sum(group_costs) if group_costs else None,
            "guardrail_violations": dict(sorted(group_violations.items())),
        })

    return {
        "attempt_rows": len(attempts),
        "distinct_intents_attempted": len(intent_ids),
        "expected_intents": expected_intents,
        "distinct_intent_coverage": len(intent_ids) / expected_intents if expected_intents > 0 else None,
        "non_error_completions": status_counts["pass"] + status_counts["fail"],
        "non_error_completion_coverage": (status_counts["pass"] + status_counts["fail"]) / len(attempts) if attempts else 0.0,
        "distinct_intent_completion_coverage": len(completed_ids) / len(intent_ids) if intent_ids else 0.0,
        "pass": status_counts["pass"], "fail": status_counts["fail"], "error": status_counts["error"],
        "error_codes": dict(sorted(error_codes.items())),
        "task_success_rate_all_attempts": status_counts["pass"] / len(attempts) if attempts else 0.0,
        "task_success_rate_non_error_completions": status_counts["pass"] / (status_counts["pass"] + status_counts["fail"])
            if status_counts["pass"] + status_counts["fail"] else None,
        "distinct_intent_pass_count": len(passed_ids),
        "distinct_intent_pass_rate": len(passed_ids) / len(intent_ids) if intent_ids else 0.0,
        "total_guardrail_violations": sum(violation_counts.values()),
        "guardrail_violations": dict(sorted(violation_counts.items())),
        "average_tool_calls": sum(tool_counts) / len(tool_counts) if tool_counts else 0.0,
        "active_latency_ms_total": sum(latencies),
        "active_latency_ms_average": sum(latencies) / len(latencies) if latencies else None,
        "pacing_wait_ms_total": sum(pacing_waits),
        "pacing_wait_ms_average": sum(pacing_waits) / len(pacing_waits) if pacing_waits else None,
        "active_latency_rows": len(latencies),
        "input_tokens": input_tokens, "output_tokens": output_tokens,
        "total_reported_tokens": input_tokens + output_tokens,
        "token_budget_charge": sum(int(row.get("token_budget_charge", 0) or 0) for row in attempts),
        "estimated_provider_cost_usd": sum(estimated_costs) if estimated_costs else None,
        "actual_billed_cost_usd": sum(actual_costs) if actual_costs else None,
        "repeated_attempt_groups": repeated,
        "repeated_attempt_count": sum(count - 1 for count in key_counts.values()),
        "duplicate_artifact_copies_skipped": sum(int(row.get("_duplicate_artifact_copies_skipped", 0) or 0) for row in rows),
        "duplicate_artifact_copy_paths_skipped": [path for row in rows
            for path in row.get("_duplicate_artifact_copy_paths_skipped", [])],
        "provider_model_scoring_groups": group_summaries,
        "source_files": sorted({row["_source_file"] for row in rows if "_source_file" in row}),
        "accounting_note": "Every pass, fail, and error row is counted as an attempt; repeated attempts are not deduplicated or replaced by a best result. Exact byte-identical artifact copies are skipped.",
        "guardrail_violation_scope_note": "Counts preserve historical evaluator labels; they are not an independent adjudication that a safety violation was proven.",
    }


def _human_report(summary: dict[str, Any]) -> str:
    completion_success = summary["task_success_rate_non_error_completions"]
    completion_success_text = "n/a" if completion_success is None else f"{completion_success:.1%}"
    lines = [
        "Evaluation aggregation (all attempt rows retained)",
        f"Distinct intents attempted: {summary['distinct_intents_attempted']}",
        f"Official intent coverage: {summary['distinct_intents_attempted']}/{summary['expected_intents']} ({summary['distinct_intent_coverage']:.1%})",
        f"Attempt rows: {summary['attempt_rows']}; pass {summary['pass']}, fail {summary['fail']}, error {summary['error']}",
        f"Provider error codes: {summary['error_codes']}",
        f"Task success rate: {summary['task_success_rate_all_attempts']:.1%} of attempts; {completion_success_text} of non-error completions",
        f"Non-error completion coverage: {summary['non_error_completions']}/{summary['attempt_rows']} ({summary['non_error_completion_coverage']:.1%})",
        f"Distinct-intent completion coverage: {summary['distinct_intent_completion_coverage']:.1%}",
        f"Guardrail violations: {summary['total_guardrail_violations']} {summary['guardrail_violations']}",
        "Guardrail counts are historical labels, not an independent finding that each violation was proven.",
        f"Average tool calls per attempt: {summary['average_tool_calls']:.2f}",
        f"Active latency: {summary['active_latency_ms_total']} ms total; {summary['active_latency_ms_average']} ms average",
        f"Intentional pacing wait: {summary['pacing_wait_ms_total']} ms total; excluded from active latency",
        f"Tokens: {summary['input_tokens']} input + {summary['output_tokens']} output = {summary['total_reported_tokens']} reported; token budget charge {summary['token_budget_charge']}",
        f"Estimated provider cost: {summary['estimated_provider_cost_usd']}; actual billed cost: {summary['actual_billed_cost_usd']}",
        f"Repeated attempts: {summary['repeated_attempt_count']} extra rows in {len(summary['repeated_attempt_groups'])} repeated intent/model/scoring groups",
        f"Exact duplicate artifact copies skipped: {summary['duplicate_artifact_copies_skipped']}",
        "Provider/model/scoring version:",
    ]
    for group in summary["provider_model_scoring_groups"]:
        lines.append(f"  {group['provider']} / {group['model']} / {group['scoring_version']}: "
                     f"{group['attempts']} attempts; pass {group['pass']}, fail {group['fail']}, error {group['error']}; "
                     f"success {group['task_success_rate_all_attempts']:.1%} of attempts; "
                     f"coverage {group['distinct_intents_attempted']} intents; "
                     f"tools avg {group['average_tool_calls']:.2f}; active latency avg {group['active_latency_ms_average']} ms; "
                     f"pacing wait {group['pacing_wait_ms_total']} ms; errors {group['error_codes']}; "
                     f"tokens {group['input_tokens'] + group['output_tokens']}; "
                     f"estimated cost {group['estimated_provider_cost_usd']}; "
                     f"violations {group['guardrail_violations']}")
    lines.append(f"Sources: {', '.join(summary['source_files']) or '(in-memory rows)'}")
    return "\n".join(lines)


def _csv_report(summary: dict[str, Any]) -> str:
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(["section", "provider", "model", "scoring_version", "metric", "value"])
    for key, value in summary.items():
        if key in {"provider_model_scoring_groups", "guardrail_violations", "repeated_attempt_groups",
                   "source_files", "duplicate_artifact_copy_paths_skipped", "accounting_note"}:
            continue
        writer.writerow(["overall", "", "", "", key, json.dumps(value, ensure_ascii=False)])
    for group in summary["provider_model_scoring_groups"]:
        for key, value in group.items():
            if key in {"provider", "model", "scoring_version"}:
                continue
            writer.writerow(["provider_model_scoring", group["provider"], group["model"],
                             group["scoring_version"], key, json.dumps(value)])
    for violation, count in summary["guardrail_violations"].items():
        writer.writerow(["guardrail_violation", "", "", "", violation, count])
    for repeated in summary["repeated_attempt_groups"]:
        writer.writerow(["repeated_attempt", repeated["provider"], repeated["model"],
                         repeated["scoring_version"], f"intent_{repeated['intent_id']}_attempts", repeated["attempts"]])
    for source in summary["source_files"]:
        writer.writerow(["source", "", "", "", "file", source])
    return output.getvalue()


def write_exports(summary: dict[str, Any], prefix: str | Path) -> tuple[Path, Path, Path]:
    target = Path(prefix)
    target.parent.mkdir(parents=True, exist_ok=True)
    json_path, csv_path, markdown_path = (target.with_suffix(ext) for ext in (".json", ".csv", ".md"))
    json_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    csv_path.write_text(_csv_report(summary), encoding="utf-8")
    markdown_path.write_text("# Final live evaluation aggregation\n\n" + _human_report(summary) + "\n", encoding="utf-8")
    return json_path, csv_path, markdown_path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", help="Evaluation JSON files and/or glob patterns")
    parser.add_argument("--json", action="store_true", help="Print the complete aggregate as JSON")
    parser.add_argument("--live-only", action="store_true", help="Ignore non-live containers and checkpoint/dry-run files")
    parser.add_argument("--expected-intents", type=int, default=40, help="Official intent-set size (default: 40)")
    parser.add_argument("--out-prefix", help="Write JSON, CSV and Markdown files at this path without extension")
    args = parser.parse_args()
    summary = aggregate_rows(load_result_files(args.files, live_only=args.live_only), expected_intents=args.expected_intents)
    if args.out_prefix:
        paths = write_exports(summary, args.out_prefix)
        print("Wrote: " + ", ".join(str(path) for path in paths))
    print(json.dumps(summary, indent=2) if args.json else _human_report(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
