#!/bin/sh
set -eu

# Reuse the selected Codex checkout's pinned V8 release and source staging.
cd /src
version=$(python3 .github/scripts/rusty_v8_bazel.py resolved-v8-crate-version)
target=aarch64-unknown-linux-gnu
profile=ptrcomp_sandbox_release
archive="librusty_v8_${profile}_${target}.a.gz"
binding="src_binding_${profile}_${target}.rs"
manifest="rusty_v8_${profile}_${target}.sha256"
trusted="third_party/v8/rusty_v8_$(printf '%s' "$version" | tr . _)_release_manifests.sha256"
release="https://github.com/openai/codex/releases/download/rusty-v8-v$version"
mkdir -p /opt/codex-v8 /tmp/codex-v8-build
for name in "$manifest" "$archive" "$binding"; do
  curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 --max-time 300 \
    "$release/$name?build=$(date +%s)" -o "/opt/codex-v8/$name"
done
checksum=$(awk -v manifest="$manifest" '$2 == manifest { print $1 }' "$trusted")
test -n "$checksum"
cd /opt/codex-v8
printf '%s  %s\n' "$checksum" "$manifest" | sha256sum -c -
sha256sum -c "$manifest"
mv "$archive" archive.a.gz
mv "$binding" binding.rs
cd /src
export GITHUB_WORKSPACE=/src RUNNER_TEMP=/tmp/codex-v8-build
export RUSTY_V8_ARCHIVE=/opt/codex-v8/archive.a.gz RUSTY_V8_SRC_BINDING_PATH=/opt/codex-v8/binding.rs
python3 .github/scripts/prebuilt_v8_source.py
