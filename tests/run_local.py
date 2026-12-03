"""Run OdinStream's local suites with the current Python environment."""

import os
from pathlib import Path
import subprocess
import sys


ROOT = Path(__file__).resolve().parent.parent


def main() -> int:
    npm = "npm.cmd" if os.name == "nt" else "npm"
    unittest = [sys.executable, "-m", "unittest", "discover", "-s", "tests"]
    checks = (
        ("Backend", "backend", unittest),
        ("Deployment smoke logic", ".", [*unittest, "-p", "test_deploy_smoke_checks.py"]),
        ("Frontend", "frontend", [npm, "test"]),
        ("Production build", "frontend", [npm, "run", "build"]),
        ("Browser workflows", "frontend", [npm, "run", "test:e2e"]),
    )
    failed = []
    for name, directory, command in checks:
        print(f"\n{name}", flush=True)
        try:
            result = subprocess.run(command, cwd=ROOT / directory, check=False)
            if result.returncode:
                failed.append(name)
        except FileNotFoundError:
            print(f"Command not found: {command[0]}", file=sys.stderr)
            failed.append(name)

    if failed:
        print("\nFailed: " + ", ".join(failed), file=sys.stderr)
    else:
        print("\nAll local suites passed.")
    return int(bool(failed))


if __name__ == "__main__":
    sys.exit(main())
