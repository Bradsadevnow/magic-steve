"""Build Magic Steve's bridge patches against the installed mage-bench classes."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent.parent
PATCHES = ROOT / "docs" / "patches"
SOURCES = Path("Mage.Client.Bridge/src/main/java")
CHANGES = {
    "mage-bench-mana-auto-tap.patch": Path("mage/client/bridge/processor/BridgeDecisionFlowService.java"),
    "mage-bench-choose-ability-cancel.patch": Path("mage/client/bridge/processor/BridgeDecisionFlowService.java"),
    "mage-bench-trigger-choices.patch": Path("mage/client/bridge/BridgeCardFormatter.java"),
    "mage-bench-terminal-evidence.patch": Path("mage/client/bridge/processor/BridgeCallbackDispatcher.java"),
    # Steve vs. Steven: host a table with two human seats for two bridges (inert without -Dxmage.bridge.opponentType=bridge).
    "mage-bench-bridge-host.patch": Path("mage/client/bridge/BridgeClient.java"),
}


def archive_classes(source, target):
    with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
        for entry in sorted(source.rglob("*.class")):
            archive.write(entry, entry.relative_to(source).as_posix())


def publish(target, content):
    # Stage beside the target so Windows gives the artifact the launcher's directory permissions.
    file = tempfile.NamedTemporaryFile(dir=target.parent, prefix="publish-", delete=False)
    staged = Path(file.name)
    try:
        with file:
            file.write(content)
        staged.replace(target)
    finally:
        staged.unlink(missing_ok=True)


def build():
    launchers = Path(os.environ.get("MAGIC_LAUNCHERS") or "C:/Users/bradl/dev")
    bridge = launchers / "mage-bench"
    base = bridge / "Mage.Client.Bridge" / "target" / "classes"
    output = ROOT / ".bridge-build"
    output.mkdir(exist_ok=True)
    dependencies = (launchers / "bridge-cp.txt").read_text(encoding="utf-8").strip()

    with tempfile.TemporaryDirectory(prefix="build-", dir=output) as scratch:
        staging = Path(scratch)
        patch_env = {**os.environ, "GIT_CEILING_DIRECTORIES": str(output.resolve())}
        unique_sources = list(dict.fromkeys(CHANGES.values()))
        for patch, source in CHANGES.items():
            relative = SOURCES / source
            target = staging / relative
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((bridge / relative).read_bytes())
            original = target.read_bytes()
            subprocess.run(["git", "apply", str(PATCHES / patch)], cwd=staging, env=patch_env, check=True)
            if target.read_bytes() == original:
                raise RuntimeError(f"{patch} did not modify {source}")

        # Compile against the installed build, without modifying its checkout or target directory.
        base_jar = staging / "base.jar"
        archive_classes(base, base_jar)
        classes = staging / "classes"
        classes.mkdir()
        subprocess.run([
            "javac", "-encoding", "UTF-8", "-proc:none",
            "-classpath", os.pathsep.join([str(base_jar), dependencies]),
            "-d", str(classes),
            *(str(staging / SOURCES / filename) for filename in unique_sources),
        ], check=True)
        for source in unique_sources:
            if not (classes / source.with_suffix(".class")).is_file():
                raise RuntimeError(f"javac did not emit {source.with_suffix('.class')}")

        ready = staging / "mage-steve-bridge.jar"
        archive_classes(classes, ready)
        content = ready.read_bytes()
        digest = hashlib.sha256(content).hexdigest()[:16]
        destination = output / f"mage-steve-bridge-{digest}.jar"
        publish(destination, content)
        publish(output / "current", (destination.name + "\n").encode("ascii"))
        print(destination)


if __name__ == "__main__":
    build()
