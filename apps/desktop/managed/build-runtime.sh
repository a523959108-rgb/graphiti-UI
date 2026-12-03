#!/bin/bash
# Build-time tools only. End users receive the runtime inside the installer.
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo 'Build this runtime on Apple Silicon.' >&2; exit 1; }
assets="${GRAPHITI_BUILD_CACHE:-$HOME/Library/Caches/graphiti-console-build}"
mkdir -p "$assets" ../dist
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
runtime="$stage/runtime"
mkdir -p "$runtime"/{graphiti,ollama}
sha=b22ae9eb76e7caeb285396f1838c85ef1c35494e
if [[ ! -d "$assets/upstream/.git" ]]; then
  git clone --quiet --depth 1 --branch v0.32.1 https://github.com/getzep/graphiti.git "$assets/upstream"
fi
git -C "$assets/upstream" archive "$sha" mcp_server LICENSE | tar -x -C "$runtime/graphiti"
(cd "$runtime/graphiti" && patch -s -p1 < "$OLDPWD/relate.patch")
# A private, relocatable Python build. Never copy the developer's site-packages.
export UV_PYTHON_INSTALL_DIR="$assets/python"
uv python install --no-bin 3.12.13
pythonroot="$UV_PYTHON_INSTALL_DIR/cpython-3.12.13-macos-aarch64-none"
cp -R "$pythonroot" "$runtime/python"
uv pip install --no-config --only-binary :all: --require-hashes --target "$runtime/site" --python "$runtime/python/bin/python3" -r requirements.txt
patch -s -d "$runtime" -p1 < provider-runtime.patch
archive="$assets/ollama-darwin.tgz"
if [[ ! -f "$archive" ]]; then
  curl -fL --retry 3 https://github.com/ollama/ollama/releases/download/v0.40.19/ollama-darwin.tgz -o "$archive.part"
  mv "$archive.part" "$archive"
fi
echo "c335802128e9ac33fc0599fa9da661c3d44fbe0dc0176bb6a2f4134386205942  $archive" | shasum -a 256 -c -
tar xzf "$archive" -C "$runtime/ollama"
if [[ "${GRAPHITI_OFFICIAL_BUILD:-}" == 1 ]]; then
  /usr/bin/python3 "$PWD/sign-runtime.py" "$runtime"
fi
COPYFILE_DISABLE=1 tar czf ../dist/runtime.tgz.part -C "$runtime" .
mv ../dist/runtime.tgz.part ../dist/runtime.tgz
