"""Which checked source paths affect the Compose build and smoke tests."""
import sys


NATIVE_FILES = {
    b"scripts/sync-motion-defaults.mjs",
    b"src/internal/motion-defaults.ts",
    b"src/internal/motion-defaults.json",
    b"src/internal/motion-default-values.generated.ts",
    b"src/motion/model.ts",
    b"src/motion/types.ts",
    b".github/workflows/native-compose.yml",
    b".github/workflows/release-compose.yml",
    b".github/workflows/ci.yml",
    b".github/scripts/source_transition.py",
    b".github/scripts/native_compose_inputs.py",
}


def includes_native(paths):
    return any(path in NATIVE_FILES or path == b"native/compose"
               or path.startswith(b"native/compose/") for path in paths)


if __name__ == "__main__":
    data = sys.stdin.buffer.read()
    if data and not data.endswith(b"\0"):
        raise ValueError("Incomplete checked path stream")
    print("true" if includes_native(data.split(b"\0")) else "false")
