"""Build Magic Steve's bridge from its one source: the magic-steve branch of Brad's mage-bench fork.

Every bridge change lives as a commit on that branch (Bradsadevnow/mage-bench, checked out at
$MAGIC_LAUNCHERS/mage-bench). This builds the bridge module with Maven (its tests run unless --skip-tests),
copies the jar into .bridge-build/ under a name carrying the commit and the jar's hash, and records both beside it.
Games load the jar `current` names, and each game record stamps the jar, its commit and the hash of the file it ran.

The build refuses a checkout with uncommitted tracked changes: a jar has to be one commit, exactly.
Until 2026-12-23 the bridge was stock classes plus an overlay jar built from docs/patches; see docs/MAGIC.md.
"""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / ".bridge-build"
BRANCH = "magic-steve"


def git(checkout, *args):
    return subprocess.run(["git", *args], cwd=checkout, check=True, capture_output=True, text=True).stdout.strip()


def maven():
    found = shutil.which("mvn") or shutil.which("mvn.cmd")
    if found:
        return found
    for candidate in (Path("C:/Users/bradl/tools/apache-maven-3.9.16/bin/mvn.cmd"),):
        if candidate.exists():
            return str(candidate)
    sys.exit("Maven (mvn) not found on PATH.")


def build(skip_tests=False):
    launchers = Path(os.environ.get("MAGIC_LAUNCHERS") or "C:/Users/bradl/dev")
    checkout = launchers / "mage-bench"
    branch = git(checkout, "rev-parse", "--abbrev-ref", "HEAD")
    if branch != BRANCH:
        sys.exit(f"{checkout} is on {branch}; Magic Steve's bridge is the {BRANCH} branch.")
    dirty = git(checkout, "status", "--porcelain", "--untracked-files=no")
    if dirty:
        sys.exit(f"{checkout} has uncommitted changes; commit them on {BRANCH} first:\n{dirty}")
    commit = git(checkout, "rev-parse", "HEAD")

    command = [maven(), "-o", "-q", "-pl", "Mage.Client.Bridge", "-Dmaven.build.cache.enabled=false", "package"]
    if skip_tests:
        command.append("-DskipTests")
    subprocess.run(command, cwd=checkout, check=True, shell=os.name == "nt")
    built = checkout / "Mage.Client.Bridge" / "target" / "mage-client-bridge.jar"
    content = built.read_bytes()
    sha = hashlib.sha256(content).hexdigest()

    OUTPUT.mkdir(exist_ok=True)
    name = f"mage-bench-bridge-{commit[:12]}-{sha[:16]}.jar"
    (OUTPUT / name).write_bytes(content)
    record = {"jar": name, "commit": commit, "branch": BRANCH, "jar_sha256": sha, "tests": not skip_tests,
              "built_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
    (OUTPUT / f"{name}.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    # Bytes, not text: on Windows text mode would end the line \r\n, and the launcher would read the \r as part of the name.
    (OUTPUT / "current").write_bytes((name + "\n").encode("ascii"))
    print(OUTPUT / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--skip-tests", action="store_true", help="skip the bridge's Java tests")
    build(parser.parse_args().skip_tests)
