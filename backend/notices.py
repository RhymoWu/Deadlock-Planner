"""Collect license texts from the locked build environment without copying local paths."""

import sys
from importlib.metadata import distributions
from pathlib import Path


def notices():
    yield (
        "CPython "
        + sys.version.split()[0]
        + "\n"
        + (Path(sys.base_prefix) / "LICENSE.txt").read_text(encoding="utf8")
    )
    for package in sorted(distributions(), key=lambda d: d.name.lower()):
        files = [
            f
            for f in package.files or []
            if ".dist-info/" in str(f)
            and f.name.lower().startswith(("license", "licence", "copying", "notice"))
        ]
        if not files:
            continue
        yield (
            package.name
            + " "
            + package.version
            + "\n"
            + "\n".join(f.read_text(encoding="utf8") for f in files)
        )


if __name__ == "__main__":
    sys.stdout.buffer.write(
        ("\n\nPython runtime and build dependencies\n\n" + "\n\n".join(notices())).encode()
    )
