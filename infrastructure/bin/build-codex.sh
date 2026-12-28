#!/bin/sh
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  printf '%s\n' 'Usage: infrastructure/bin/build-codex.sh /path/to/codex-fork [git-ref]' >&2
  exit 2
fi

infra=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fork=$1
revision=$(git -C "$fork" rev-parse --verify "${2:-HEAD}^{commit}")
rust_version=$(git -C "$fork" show "$revision:codex-rs/rust-toolchain.toml" | sed -n 's/^channel = "\([0-9.]*\)".*/\1/p')
if [ -z "$rust_version" ]; then
  printf '%s\n' 'Could not determine a pinned Rust version for this Codex revision.' >&2
  exit 2
fi
stage=$(mktemp -d)
trap 'rm -r -- "$stage"' EXIT
git -C "$fork" archive --format=tar -o "$stage/source.tar" "$revision"
mkdir "$stage/source" "$stage/output"
tar -xf "$stage/source.tar" -C "$stage/source"
cp "$infra/bin/prebuilt-v8.sh" "$stage/source/.agrippa-prebuilt-v8.sh"
docker buildx build --platform linux/arm64 --build-arg "RUST_VERSION=$rust_version" \
  --file "$infra/Dockerfile.codex" --output "type=local,dest=$stage/output" "$stage/source"
mkdir -p "$infra/.build"
install -m 0755 "$stage/output/codex" "$infra/.build/codex.tmp"
mv "$infra/.build/codex.tmp" "$infra/.build/codex"
printf '%s\n' "$revision" > "$infra/.build/codex-revision"
printf 'Prepared Linux ARM64 Codex %s at %s/.build/codex\n' "$revision" "$infra"
