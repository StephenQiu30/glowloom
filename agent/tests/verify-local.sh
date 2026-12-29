#!/usr/bin/env bash
# Local Agent acceptance. All service state belongs to this process, including
# the cluster that receives the two repository schemas. Never reuse a dev DB.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
cd "$root"
for cmd in go node pnpm initdb pg_ctl psql createdb redis-server ffprobe ffmpeg; do
  command -v "$cmd" >/dev/null || { echo "Missing $cmd" >&2; exit 2; }
done
for service in agent canvas frontend; do
  test -d "$service/node_modules" || { echo "Install $service dependencies first." >&2; exit 2; }
done
# Drop application endpoints, credentials, model defaults and libpq overrides.
dtd="${GLOWLOOM_TEST_FCPXML_DTD:-}"
wait_for_expiry="${GLOWLOOM_TEST_AGENT_WAIT_FOR_EXPIRY:-0}"
export_parent="${GLOWLOOM_TEST_AGENT_EXPORT_PARENT:-}"
if [[ -n "$export_parent" ]]; then
  [[ "$export_parent" == /* && -d "$export_parent" && -w "$export_parent" ]] || {
    echo 'GLOWLOOM_TEST_AGENT_EXPORT_PARENT must be an existing writable absolute directory.' >&2
    exit 2
  }
fi
for key in $(compgen -e); do
  case "$key" in GLOWLOOM_*|PG*|DATABASE_URL|REDIS_URL|LANGFUSE_*|OPENAI_*|ANTHROPIC_*) unset "$key";; esac
done
go_timeout=15m
if [[ "$wait_for_expiry" == 1 ]]; then
  export GLOWLOOM_TEST_AGENT_WAIT_FOR_EXPIRY=1
  echo "Running two real quote-expiry waits on local fixtures (about 30 additional minutes)."
  go_timeout=50m
elif [[ "$wait_for_expiry" != 0 ]]; then
  echo "GLOWLOOM_TEST_AGENT_WAIT_FOR_EXPIRY accepts only 0 or 1." >&2
  exit 2
fi
if [[ -n "$dtd" ]]; then
  test -f "$dtd" && command -v xmllint >/dev/null || { echo 'Missing FCPXML DTD or xmllint.' >&2; exit 2; }
  export GLOWLOOM_TEST_FCPXML_DTD="$dtd"
fi
export CI=1 NEXT_TELEMETRY_DISABLED=1 GIN_MODE=release NO_COLOR=1
temp=$(mktemp -d /tmp/glowloom-verify.XXXXXXXX)
temp=$(cd "$temp" && pwd -P)
pids=()
finish() {
  local code=$?
  trap - EXIT
  for pid in "${pids[@]:-}"; do
    if [[ -n "$pid" ]]; then kill -TERM "$pid" 2>/dev/null || true; fi
  done
  for pid in "${pids[@]:-}"; do
    if [[ -n "$pid" ]]; then wait "$pid" || true; fi
  done
  if [[ -f "$temp/pg/postmaster.pid" ]]; then
    pg_ctl -D "$temp/pg" -w -m fast stop >/dev/null || { echo "Check $temp/pg" >&2; exit 1; }
  fi
  rm -rf -- "$temp"
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
if [[ -n "$export_parent" ]]; then
  export GLOWLOOM_TEST_AGENT_FIXTURES="$temp/downloads"
  mkdir "$GLOWLOOM_TEST_AGENT_FIXTURES"
fi

# The receipt fixture deliberately pins port 19000. Refuse to attach to an
# existing listener. All other ports are allocated by the OS on loopback.
ports=$(node --input-type=module <<'JS'
import {createServer} from 'node:net';
const ports = [];
for(const n of [19000,0,0]){
  const server=createServer();
  await new Promise((resolve,reject)=>server.once('error', reject).listen(n, '127.0.0.1', resolve));
  if (!n) ports.push(server.address().port);
  server.unref();
}
console.log(ports.join(' '));
JS
)
read -r PGPORT redis_port <<<"$ports"
export PGPORT PGHOST=127.0.0.1 PGUSER=postgres PGDATABASE=postgres
PGPASSWORD=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
export PGPASSWORD
printf '%s\n' "$PGPASSWORD" > "$temp/password"
initdb -D "$temp/pg" -U postgres --locale=C -E UTF8 -A scram-sha-256 --pwfile="$temp/password" >"$temp/init.log"
pg_ctl -D "$temp/pg" -l "$temp/postgres.log" -o "-F -p $PGPORT -h 127.0.0.1 -k ''" -w start
[[ "$(psql -XAtc 'SHOW data_directory')" == "$temp/pg" ]]
psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
\getenv secret PGPASSWORD
CREATE ROLE glowloom_app NOLOGIN;
CREATE ROLE glowloom_identity NOLOGIN;
CREATE ROLE glowloom_creation NOLOGIN;
CREATE ROLE glowloom_media NOLOGIN;
CREATE ROLE glowloom_execution NOLOGIN;
CREATE ROLE glowloom_canvas NOLOGIN;
CREATE ROLE glowloom_agent LOGIN PASSWORD :'secret';
CREATE ROLE glowloom_gateway LOGIN PASSWORD :'secret';
CREATE ROLE canvas_service_runtime LOGIN IN ROLE glowloom_canvas PASSWORD :'secret';
SQL
createdb glowloom_ci_seed
psql -Xq -d glowloom_ci_seed -v ON_ERROR_STOP=1 -1 -f backend/db/schema.sql -f backend/db/data.sql >"$temp/seed.log"
createdb canvas_service_test
psql -Xq -d canvas_service_test -v ON_ERROR_STOP=1 -1 -f backend/db/canvas.sql >"$temp/canvas.log"
for db in glowloom_agent_test glowloom_approval_ci_test glowloom_business_test glowloom_boundary_test \
  glowloom_agent_shot_ci_test glowloom_agent_canvas_test glowloom_ai_rebuild_test glowloom_reference \
  glowloom_script_quality_test glowloom_subject_storage_script_ci glowloom_bible glowloom_subject_validation_roles; do
  createdb -T glowloom_ci_seed "$db"
done
admin="postgres://postgres:$PGPASSWORD@$PGHOST:$PGPORT"
agent="postgres://glowloom_agent:$PGPASSWORD@$PGHOST:$PGPORT"
export GLOWLOOM_TEST_SCRIPT_DB_DSN="$admin/glowloom_script_quality_test?sslmode=disable"
export GLOWLOOM_TEST_SCRIPT_LOCATION_DSN="$admin/glowloom_subject_storage_script_ci?sslmode=disable"
export GLOWLOOM_TEST_BIBLE_DB_DSN="$admin/glowloom_bible?sslmode=disable"
export GLOWLOOM_TEST_SUBJECT_RECOVERY_DB_DSN="$admin/glowloom_subject_validation_roles?sslmode=disable"
export GLOWLOOM_TEST_AGENT_BUSINESS_DB_DSN="$admin/glowloom_business_test?sslmode=disable"
export GLOWLOOM_TEST_AGENT_BOUNDARY_DB_DSN="$admin/glowloom_boundary_test?sslmode=disable"
export GLOWLOOM_AGENT_TEST_DB_DSN="$agent/glowloom_boundary_test?sslmode=disable"
export GLOWLOOM_TEST_GATEWAY_BOUNDARY_DB_DSN="postgres://glowloom_gateway:$PGPASSWORD@$PGHOST:$PGPORT/glowloom_boundary_test?sslmode=disable"
export GLOWLOOM_TEST_GATEWAY_DATABASE_URL="postgres://glowloom_gateway:$PGPASSWORD@$PGHOST:$PGPORT/glowloom_ai_rebuild_test?sslmode=disable"
export GLOWLOOM_TEST_AGENT_SHOT_DB_DSN="$admin/glowloom_agent_shot_ci_test?sslmode=disable"
export GLOWLOOM_TEST_AGENT_CANVAS_DB_DSN="$admin/glowloom_agent_canvas_test?sslmode=disable"
export GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN="$agent/glowloom_agent_test?sslmode=disable"
# Pi conformance and durable replay use per-test partitions in this isolated Agent database.
export GLOWLOOM_TEST_PI_STORAGE_DB_DSN="$GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN"
export GLOWLOOM_TEST_APPROVAL_DB_DSN="$agent/glowloom_approval_ci_test?sslmode=disable"
export GLOWLOOM_TEST_GATEWAY_RUNTIME_DB_DSN="postgres://glowloom_gateway:$PGPASSWORD@$PGHOST:$PGPORT/glowloom_agent_test?sslmode=disable"
export GLOWLOOM_TEST_AI_REBUILD_DSN="$admin/glowloom_ai_rebuild_test?sslmode=disable"
export GLOWLOOM_TEST_CANVAS_DB_DSN="$admin/glowloom_reference?sslmode=disable"
export GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN="postgres://canvas_service_runtime:$PGPASSWORD@$PGHOST:$PGPORT/canvas_service_test?sslmode=disable&options=-c%20role%3Dglowloom_canvas"
export GLOWLOOM_TEST_GATEWAY_REDIS_URL="redis://127.0.0.1:$redis_port/1"
export GLOWLOOM_TEST_CANVAS_REDIS_URL="redis://127.0.0.1:$redis_port/0"
export GLOWLOOM_TEST_WEB_REDIS_SOCKET="$temp/web-redis.sock"
export GLOWLOOM_TEST_AGENT_ENTRYPOINT="$root/agent/dist/src/main.js" GLOWLOOM_TEST_AGENT_MCP_INTEROP=1
export GLOWLOOM_TEST_RECEIPT_STORAGE_CONFIG="$temp/cos.json"
cat > "$temp/cos.json" <<'JSON'
{"endpoint":"http://127.0.0.1:19000","bucket":"glowloom-receipt-test","region":"us-east-1","access_key":"test-main","secret_key":"fixture-test"}
JSON
unset PGPASSWORD
(cd backend && go build -o "$temp/cos" ./tests/storagefixture/cmd/cosfixture)
start_fixture() {
  local port=$1
  shift
  "$@" >"$temp/$port.log" 2>&1 &
  local pid=$!
  pids+=("$pid")
  for ((i=0;i<250;i++)); do
    kill -0 "$pid" 2>/dev/null || break
    if (: >/dev/tcp/127.0.0.1/"$port") 2>/dev/null; then
      kill -0 "$pid" && return 0
    fi
    sleep .1
  done
  tail -20 "$temp/$port.log" >&2
  return 1
}
start_fixture 19000 "$temp/cos"
start_fixture "$redis_port" redis-server --bind 127.0.0.1 --port "$redis_port" --dir "$temp" \
  --unixsocket "$GLOWLOOM_TEST_WEB_REDIS_SOCKET" --unixsocketperm 700 --save '' --appendonly no

pnpm --dir canvas run build
pnpm --dir agent run build
pnpm --dir agent test --runInBand --json --outputFile="$temp/agent.json"
# This one case needs a short-lived Canvas grant created by the Go test below.
node - "$temp/agent.json" <<'JS'
const report=require(process.argv[2]);
const omitted=report.testResults.flatMap(s=>s.assertionResults).filter(a=>a.status!=='passed');
if(!report.numPassedTests || omitted.length!==1 || !omitted[0].title.includes('calls the isolated Canvas MCP')) throw Error('Unexpected Agent skips');
JS
cd backend
for pid in "${pids[@]}"; do kill -0 "$pid"; done
run_go() {
  go test -v -p 1 -race -count=1 -timeout="$go_timeout" "$@" >"$temp/go.log" 2>&1 || {
    grep -E '(FAIL|Error:|Error Trace:|panic:|ended before|child logs:)' "$temp/go.log" | cut -c1-360 | head -60 >&2 || true
    tail -60 "$temp/go.log" >&2
    return 1
  }
  if grep -E -- '--- SKIP:|no tests to run' "$temp/go.log"; then return 1; fi
  grep '^ok' "$temp/go.log"
  printf "Go cases passed %s\n" "$(grep -c '^--- PASS:' "$temp/go.log")"
}
# Opt in on a machine with the requested Playwright browser channel.
if [[ -n "${PI_BROWSER_CHANNEL:-}" ]]; then
  (cd ../frontend && node tests/browser/check-conversation-journey.mjs)
  run_go -tags=browserqa ./tests/agentboundary -run '^TestPiNativeBrowser$'
fi
run_go ./tests/boundaries ./tests/agentbusiness ./tests/agent/... ./tests/agentboundary \
  ./internal/app/agent ./internal/app/aigateway ./tests/aigateway
GLOWLOOM_TEST_CANVAS_AGENT_LOOP=1 run_go ./tests/canvas -run '^TestIndependentCanvasMCPCommitsAndNotifiesLiveEditor$'
grep -E 'Tests:.*[ ,]1 passed,' "$temp/go.log" >/dev/null || {
  echo 'The granted Canvas MCP test did not run.' >&2
  exit 1
}
echo 'Agent Canvas MCP case passed with a Go-issued grant and a live editor.'
run_go ./tests/media -run '^Test(Project(FCPXMLPreserves|ExportsContain|ExportRejects|ArtifactRejects|XMLPreserves)|ReviewReference|ReferenceVisuals)'
if [[ -n "$dtd" ]]; then
  run_go ./tests/media -run '^TestProjectFCPXMLMatchesOfficialAppleDTD$'
else
  echo 'Optional Apple FCPXML DTD validation not requested (GLOWLOOM_TEST_FCPXML_DTD unset).'
fi
run_go ./tests/script
(
  cd ..
  # The two-account adoption and Bible tests use the same local profile as CI.
  export GLOWLOOM_TEST_STORAGE_AK=metadata-fixture GLOWLOOM_TEST_STORAGE_SK=metadata-fixture-secret
  GLOWLOOM_OBJECT_STORAGE_CONFIG=$(node --input-type=module - <<'JS'
import {readFileSync} from 'node:fs';
const lines=readFileSync('.github/workflows/ci.yml','utf8').split('\n');
const schema=JSON.parse(lines.find(s=>s.trim().startsWith('{"schema_version":1,"revision":"1","default_write_profile":"test-main"')));
const profile=schema.profiles['test-main'];
if(Object.keys(schema.profiles).length!==1 || profile.endpoint!=='http://127.0.0.1:19000' ||
  profile.signing_endpoint!==profile.endpoint || profile.credentials.access_key_env!=='GLOWLOOM_TEST_STORAGE_AK' ||
  profile.credentials.secret_key_env!=='GLOWLOOM_TEST_STORAGE_SK') throw Error('Check local object fixture');
profile.bucket='glowloom-receipt-test';
console.log(JSON.stringify(schema));
JS
  )
  export GLOWLOOM_OBJECT_STORAGE_CONFIG
  cd backend
  run_go ./tests/canvas -run '^Test(TeamAssistantCandidate|TeamAgentSessionDistinguishes|CanvasReplaceMedia|CanvasConcurrentMediaReplacement|YjsTwoAccountsGuard|YjsTwoAccountsThreeSockets)'
  run_go ./tests/bible/...
)
cd ../frontend
pnpm test --runInBand --detectOpenHandles --json --outputFile="$temp/frontend.json" --testPathPatterns='tests/unit/(theme-policy|business-storage-policy|.*/(conversations|agent|short-drama|timeline|studio|script|bible)/|components/canvas/assistant|.*(agent-|conversation|memory-preference|task-plan-state|generation-dialog|result-media|project-media|project-preview|occurrence|product-|home-creation))'
node - "$temp/frontend.json" <<'JS'
const report=require(process.argv[2]);
if(!report.numPassedTests || report.numPendingTests || report.numTodoTests) throw Error('Unexpected frontend omissions');
JS

if [[ -n "$export_parent" ]]; then
  # No logs, signed URLs, environment files or database dumps in this directory.
  node --input-type=module - "$GLOWLOOM_TEST_AGENT_FIXTURES" "$export_parent" <<'JS'
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const [source,parent] = process.argv.slice(2);
const names = ['episode','sample','product','sequence'].flatMap(s => [s+'.mp4',s+'.zip']);
const files = [...names,'episode.srt'].map(name => {
  const data = readFileSync(join(source,name));
  if (!data.length) throw Error('Empty export: ' + name);
  return {name,data,hash:createHash('sha256').update(data).digest('hex')};
});
const dir=mkdtempSync(join(parent,'glowloom-agent-'));
for (const {name,data} of files) writeFileSync(join(dir,name),data,{flag:'wx'});
writeFileSync(join(dir,'SHA256SUMS'),files.map(f => f.hash+'  '+f.name+'\n').join(''),{flag:'wx'});
console.log('Synthetic Agent exports:', dir);
JS
fi
