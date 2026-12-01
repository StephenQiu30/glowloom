#!/usr/bin/env bash
# Run offline with a Milvus credential permitted to create and load collections.
set -euo pipefail
origin=${GLOWLOOM_MILVUS_ORIGIN:?Set the Milvus REST origin}
headers=(-H 'Content-Type: application/json')
if [[ -n "${GLOWLOOM_MILVUS_TOKEN:-}" ]]; then headers+=(-H "Authorization: Bearer $GLOWLOOM_MILVUS_TOKEN"); fi
post() {
  curl --fail --silent --show-error --max-time 60 "${headers[@]}" --data-binary "$2" "$origin/v2/vectordb/$1" | jq -e 'if .code == 0 then .data else error("Milvus API code " + (.code|tostring)) end'
}
spec="$(dirname "$0")/project-evidence.json"
target=$(jq -c '{collectionName}' "$spec")
exists=$(post collections/has "$target" | jq -r '.has')
if [[ "$exists" == false ]]; then post collections/create "@$spec" >/dev/null; fi
# Reject incompatible pre-existing schemas before serving or backfilling.
post collections/describe "$target" | jq -e --slurpfile spec "$spec" '
 . as $collection | all($spec[0].schema.fields[]; . as $need |
 any($collection.fields[]; .name == $need.fieldName and .type == $need.dataType
 and ((.primaryKey // false) == ($need.isPrimary // false))
 and (if $need.elementTypeParams.dim then any(.params[]; .key == "dim" and .value == $need.elementTypeParams.dim) else true end)))' >/dev/null
post indexes/describe "$(jq -c '{collectionName,indexName:.indexParams[0].indexName}' "$spec")" |
 jq -e 'any(.[]; .fieldName=="embedding" and .metricType=="COSINE" and .indexType=="FLAT")' >/dev/null
post collections/load "$target" >/dev/null
