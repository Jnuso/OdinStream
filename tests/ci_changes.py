"""Skip expensive CI steps only when a complete diff contains known documentation."""

import json
import os
from pathlib import Path
import re
import subprocess


DOC_FILES = {"README.md", "AGENTS.md", "frontend/README.md", "backend/README.md",
             "supabase/README.md", "tests/README.md"}


def documentation_only(paths):
    return bool(paths) and all(path in DOC_FILES or path.startswith("documentation/") for path in paths)


def should_run(event_name, event):
    if event_name == "pull_request":
        before = event["pull_request"]["base"]["sha"]
        after = event["pull_request"]["head"]["sha"]
        separator = "..."
    elif event_name == "push":
        before, after = event.get("before", ""), event.get("after", "")
        separator = ".."
    else:
        # Manual checks and merge queues always validate the complete build.
        return True
    if not all(re.fullmatch(r"[0-9a-f]{40}", sha) and set(sha) != {"0"} for sha in (before, after)):
        return True
    try:
        # Include both sides of renames: moving code into docs is still a code deletion.
        paths = subprocess.check_output(
            ["git", "diff", "--name-only", "--no-renames", "-z", f"{before}{separator}{after}"],
            text=True,
        ).rstrip("\0").split("\0")
    except (subprocess.CalledProcessError, OSError):
        return True
    return not documentation_only(paths)


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    run = should_run(os.environ["GITHUB_EVENT_NAME"], event)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(f"run={'true' if run else 'false'}\n")
    print("Full validation required." if run else "Documentation-only diff; dependency installation and tests are skipped.")
