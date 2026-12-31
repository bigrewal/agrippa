#!/bin/sh
set -eu

if [ "$#" -lt 1 ]; then
  printf '%s\n' 'Usage: infrastructure/bin/dev-stack.sh synth|diff|deploy [CDK arguments]' >&2
  exit 2
fi
case "$1" in
  synth|diff|deploy) action=$1 ;;
  *) printf '%s\n' 'Choose synth, diff or deploy.' >&2; exit 2 ;;
esac
shift

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"
if [ "$action" = deploy ]; then
  mkdir -p infrastructure/.build
  set -- --outputs-file infrastructure/.build/dev-outputs.json "$@"
fi
if [ "$action" != synth ]; then
  set -- "$@" -c verifyCertificate=true
fi
exec cdk "$action" "$@"
