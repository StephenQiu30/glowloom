"""Provision Glowloom's two Logflare sources and their narrow, read-only SQL view."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from uuid import UUID, uuid4

SERVICES = ("backend", "web")
SCHEMA = Path(__file__).resolve().parents[2] / "backend/db/schema.sql"


def template(name):
    marker = "/* LOGFLARE_" + name + "\n"
    return SCHEMA.read_text().split(marker, 1)[1].split("\n*/", 1)[0]


def sql(statement):
    # libpq environment / pgpass keeps passwords out of process arguments.
    result = subprocess.run(["psql", "-qXAt", "-v", "ON_ERROR_STOP=1"],
                            input=statement, text=True, check=True, stdout=subprocess.PIPE)
    return result.stdout.strip()


def api(origin, path, token, payload=None):
    req = Request(origin + path, headers={"x-api-key": token, "Content-Type": "application/json"},
                  data=None if payload is None else json.dumps(payload).encode())
    with urlopen(req, timeout=10) as response:
        return json.load(response)


def save_credentials(path, values):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as stream:
        for key, value in values.items():
            print(f"{key}={value}", file=stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stream.name, path)


def provision(args):
    origin = args.origin.rstrip("/")
    addr = urlparse(origin)
    if addr.scheme != "https" and (addr.scheme != "http" or addr.hostname not in
            ("127.0.0.1", "localhost", "::1")):
        raise ValueError("management endpoint must use HTTPS or loopback")
    for _ in range(20):
        if sql("select exists(select 1 from pg_replication_slots where database=current_database() "
               "and slot_type='logical' and temporary and active)") == "t":
            break
        time.sleep(1)
    else:
        raise RuntimeError("Logflare metadata subscription unavailable; check its replication DSN and PostgreSQL permissions")
    admin = os.environ["LOGFLARE_PRIVATE_ACCESS_TOKEN"]
    sources = {item["name"]: item for item in api(origin, "/api/sources", admin)}
    path = Path(args.vector_env)
    values = dict(line.split("=", 1) for line in path.read_text().splitlines()) if path.exists() else {}
    ddl = template("BIND")
    for service in SERVICES:
        name = "glowloom." + service
        source = sources.get(name) or api(origin, "/api/sources", admin, {"name": name})
        source_uuid = str(UUID(source["token"]))
        key = "LOG_" + service.upper()
        if key+"_SOURCE" in values and values[key+"_SOURCE"] != source_uuid:
            raise ValueError("source UUID changed; review historical binding before switching")
        token = values.get(key+"_TOKEN")
        if not token:
            token = api(origin, "/api/access-tokens", admin, {
                "description": name + " Vector ingest", "scopes": f"ingest:source:{int(source['id'])}"
            })["token"]
            values.update({key+"_SOURCE": source_uuid, key+"_TOKEN": token})
            save_credentials(path, values)
        # Actual insertion creates the vendor source table. It is asynchronous after HTTP 200.
        bootstrap_id = str(uuid4())
        api(origin, "/api/logs?source=" + source_uuid, token,
            {"event_message": "glowloom.bootstrap", "event_id": bootstrap_id})
        table = "log_data.log_events_" + source_uuid.replace("-", "_")
        for _ in range(45):
            if sql(f"select to_regclass('{table}') is not null") == "t":
                if sql(f"select exists(select 1 from {table} where timestamp >= (clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes' and body->>'event_id'='{bootstrap_id}')") == "t":
                    break
            time.sleep(1)
        else:
            raise RuntimeError(f"{service}: HTTP accepted but PostgreSQL receipt missing")
        # Only validated UUIDs and the fixed service list can become identifiers.
        ddl = ddl.replace("__"+service.upper()+"_TABLE__", table)
        ddl = ddl.replace("__"+service.upper()+"_UUID__", source_uuid)
    sql("BEGIN;\n" + ddl + "\nCOMMIT;")
    print("Source bindings, PostgreSQL receipts and read view verified.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "bind", "prune"])
    parser.add_argument("--origin", default="http://127.0.0.1:1140")
    parser.add_argument("--vector-env", default=".local/observability/vector.env")
    args = parser.parse_args()
    if not (os.environ.get("PGDATABASE") or os.environ.get("PGSERVICE")):
        parser.error("set PGDATABASE or PGSERVICE for the dedicated log database")
    if sql("SELECT current_database() IN ('postgres','template0','template1') OR "
           "to_regnamespace('log_center') IS NOT NULL OR to_regnamespace('identity') IS NOT NULL") != "f":
        parser.error("target must be a dedicated Logflare database")
    if args.action == "prepare":
        if sql("SHOW wal_level") != "logical":
            parser.error("Logflare metadata subscription requires wal_level=logical")
        sql("BEGIN;\n" + template("PREPARE") + "\nCOMMIT;")
    elif args.action == "prune":
        while int(sql("select glowloom_read.prune()")):
            pass
    else:
        provision(args)


if __name__ == "__main__":
    try:
        main()
    except (HTTPError, OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Logflare provisioning failed: {exc}")
