import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "validate_task_case.py"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
REQUIRED_FIELDS = ("request", "checks", "expected_evidence")


def run_validator(path):
    return subprocess.run(
        [sys.executable, str(SCRIPT), str(path)],
        capture_output=True,
        text=True,
        check=False,
    )


def test_valid_fixture_passes():
    result = run_validator(FIXTURES / "task_case_valid.json")
    assert result.returncode == 0


def test_invalid_fixture_fails():
    result = run_validator(FIXTURES / "task_case_invalid.json")
    assert result.returncode == 1
    assert "expected_evidence" in result.stderr


@pytest.mark.parametrize("missing", REQUIRED_FIELDS)
def test_each_required_field_is_checked(tmp_path, missing):
    case = json.loads((FIXTURES / "task_case_valid.json").read_text(encoding="utf-8"))
    del case[missing]
    path = tmp_path / "case.json"
    path.write_text(json.dumps(case, ensure_ascii=False), encoding="utf-8")
    result = run_validator(path)
    assert result.returncode == 1
    assert missing in result.stderr
