"""Copy the repository's Supabase configuration into an isolated local QA workdir.

Run from any directory with Python 3.11+. No Docker operations or resets occur.
Generated files stay in the ignored .secrets directory; existing app data is left alone.
"""

import re
import shutil
from pathlib import Path
import tomllib

ROOT = Path(__file__).resolve().parents[2]
WORKDIR = ROOT / ".secrets" / "mvp-qa"
PROJECT = "odin-mvp-qa"


def prepare() -> Path:
    source = ROOT / "supabase"
    destination = WORKDIR.resolve()
    if (not destination.is_relative_to(ROOT.resolve())
            or not destination.is_relative_to((ROOT / ".secrets").resolve())):
        raise ValueError("The QA workdir must remain inside this checkout's .secrets directory.")
    target = destination / "supabase"
    if not target.resolve().is_relative_to(destination):
        raise ValueError("The QA configuration must remain inside its generated workdir.")
    config_path = target / "config.toml"
    if config_path.exists():
        with config_path.open("rb") as stream:
            if tomllib.load(stream)["project_id"] != PROJECT:
                raise ValueError("The destination belongs to another Supabase project.")
    config = (source / "config.toml").read_text(encoding="utf-8")
    config = re.sub(r'^project_id\s*=\s*"[^"]+"', f'project_id = "{PROJECT}"', config, flags=re.MULTILINE)
    config = re.sub(r"5432([0-9])", r"5632\1", config)
    config = re.sub(r"^inspector_port\s*=\s*8083", "inspector_port = 8183", config, flags=re.MULTILINE)
    # Analytics is not used by Auth/API checks and must not gate their startup.
    analytics = re.search(r"(?ms)^\[analytics\]\s*\n(?P<body>.*?)(?=^\[|\Z)", config)
    if analytics:
        body, replacements = re.subn(r"(?m)^enabled[ \t]*=[^\n]*$", "enabled = false", analytics["body"])
        if not replacements:
            body = "enabled = false\n" + body
        config = config[:analytics.start("body")] + body + config[analytics.end("body"):]
    else:
        config += "\n[analytics]\nenabled = false\n"
    parsed = tomllib.loads(config)
    if (parsed["project_id"] != PROJECT or parsed["api"]["port"] != 56321
            or parsed["db"]["port"] != 56322):
        raise ValueError("Source configuration changed; review isolated QA ports before starting Docker.")
    target.mkdir(parents=True, exist_ok=True)
    config_path.write_text(config, encoding="utf-8")
    for folder in ("migrations", "tests"):
        shutil.copytree(source / folder, target / folder, dirs_exist_ok=True)
    return destination


if __name__ == "__main__":
    print(f"Prepared isolated local QA configuration at {prepare()}.")
