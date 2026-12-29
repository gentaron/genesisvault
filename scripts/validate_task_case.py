import json
import sys
from pathlib import Path

REQUIRED_FIELDS = ("request", "checks", "expected_evidence")


def validate_task_case(data):
    if not isinstance(data, dict):
        return None
    return [field for field in REQUIRED_FIELDS if field not in data]


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print("usage: validate_task_case.py <task-case.json>", file=sys.stderr)
        return 1
    try:
        data = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"invalid task case: {exc}", file=sys.stderr)
        return 1
    missing = validate_task_case(data)
    if missing is None:
        print("task case must be a JSON object", file=sys.stderr)
        return 1
    if missing:
        print(f"missing fields: {', '.join(missing)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
