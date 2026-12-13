#!/usr/bin/env bash
# Run from backend/. The argument is a disposable git archive of the base commit.
set -euo pipefail
base=$(cd "${1:?missing archived backend}" && pwd)
proto=api/proto/glowloom/agent/runtime.proto
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }

# Only the exact pre-retirement contract from 3688d5ba2 has a transition.
# All other bases go directly to the workflow's normal FILE comparison.
if [[ $(sha "$base/$proto") != cda4325c548c6af43d9caa8dd871052589c5d09becac4e9f45bfe62c5b98bb07 ]]; then
  exit 0
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R "$base" "$tmp/retired"
# Frozen edit of the archived file only: 2 runtime RPCs, 6 business RPCs,
# 4 dispatch fields (reserve names and tags), and 16 standalone messages.
sed -e '29,30d' -e '55,61d' -e '492,496c\
  reserved 8 to 11;\
  reserved "project_attempt_id", "project_state", "settled_vector", "settled_usage";
' -e '500,607d' -e '636,655d' "$base/$proto" > "$tmp/retired/$proto"
test "$(sha "$tmp/retired/$proto")" = 2eeebf8d6552b12a3129bd458317de2e3594457f730a7ab77ab045cdcc4ee87b

# Require the candidate to have exactly the frozen retirement's diagnostics
# against the untouched base. Source coordinates may shift with new additions.
report() {
  local status=0
  (cd "$1" && buf breaking --against "$base" --error-format=json) > "$2.json" || status=$?
  if [[ $status != 100 ]]; then
    echo "Expected Buf compatibility diagnostics, got exit $status" >&2
    exit 1
  fi
  jq -es 'map({path,type,message}) | sort' "$2.json" > "$2"
}
report "$tmp/retired" "$tmp/expected"
jq -e 'length == 28' "$tmp/expected" > /dev/null
report . "$tmp/actual"
diff -u "$tmp/expected" "$tmp/actual"
# The subsequent full FILE check also protects the new reservations.
cp "$tmp/retired/$proto" "$base/$proto"
