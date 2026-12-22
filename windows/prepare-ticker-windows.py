"""Prepare the Windows Compose ticker override from the current upstream source."""
import os
from pathlib import Path

if os.name != "nt":
    raise SystemExit("Run this helper on Windows")

here = Path(__file__).resolve().parent
source = here.parent / "platform/ForcAD-demo/backend/lib/storage/competition.py"
target = here / "runtime" / "competition.py"
old = "AND round BETWEEN %s AND %s ORDER BY round', (team.id, task.id, max(1, tick-2), tick)"
new = "AND round=%s ORDER BY id DESC LIMIT 1', (team.id, task.id, tick)"
code = source.read_text(encoding="utf-8")
if code.count(old) != 1:
    raise SystemExit("The upstream checker query changed. Review the Windows override before starting.")
code = code.replace(old, new)
compile(code, str(target), "exec")
target.parent.mkdir(exist_ok=True)
target.write_text(code, encoding="utf-8")
