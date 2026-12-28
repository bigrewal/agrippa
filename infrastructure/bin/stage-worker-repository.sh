#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  printf '%s\n' 'Usage: infrastructure/bin/stage-worker-repository.sh /path/to/approved-repository git-ref' >&2
  exit 2
fi

infra=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
revision=$(git -C "$1" rev-parse --verify --end-of-options "$2^{commit}")
mkdir -p "$infra/.build"
stage=$(mktemp -d "$infra/.build/worker-seed.XXXXXXXX")
trap 'rm -r -- "$stage"' EXIT
git -C "$1" archive --format=tar.gz --output="$stage/worker-repository.tar.gz" "$revision"
printf '%s\n' "$revision" > "$stage/worker-repository-revision"
mv "$stage/worker-repository.tar.gz" "$infra/.build/"
mv "$stage/worker-repository-revision" "$infra/.build/"
printf '%s\n' "$revision"
