"""Replay retained Docker output through the deployed Vector routing and source credentials."""
import argparse
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import subprocess
import sys


def parse_time(value):
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    return datetime.fromisoformat(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("service", choices=["backend", "frontend"])
    parser.add_argument("--since", required=True, type=parse_time)
    parser.add_argument("--until", required=True, type=parse_time)
    parser.add_argument("--project", default="glowloom")
    parser.add_argument("--network", default="glowloom-observability_default")
    parser.add_argument("--vector-env", default=".local/observability/vector.env")
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    if (not args.since.tzinfo or not args.until.tzinfo or
            not now - timedelta(days=7) <= args.since < args.until <= now):
        parser.error("use timezone-aware timestamps within the last seven days")
    containers = subprocess.check_output(["docker", "ps", "-aq",
        "--filter", "label=com.docker.compose.project="+args.project,
        "--filter", "label=com.docker.compose.service="+args.service], text=True).split()
    if not containers:
        sys.exit("No retained containers match the project and service.")
    directory = Path(__file__).resolve().parent
    # Resolve the image pinned in the deployment manifest, so replay uses the same encoder.
    manifest = (directory.parents[1] / "docker-compose.logs.yml").read_text()
    image, = [line.strip().removeprefix("image: ") for line in manifest.splitlines()
              if line.strip().startswith("image: timberio/vector:")]
    cmd = ["docker", "run", "--rm", "-i", "--network", args.network,
        "--security-opt=no-new-privileges", "--env-file", args.vector_env,
        "-e", "VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true",
        "-e", "GLOWLOOM_REPLAY_SERVICE="+args.service,
        "-e", "GLOWLOOM_ENV="+os.environ.get("GLOWLOOM_ENV", "local"),
        "-v", str(directory)+":/etc/vector:ro", image,
        "--config", "/etc/vector/replay.yaml", "--config", "/etc/vector/vector.yaml"]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as vector:
        for container in containers:
            # The production Next and Go emitters both write the diagnostic JSON to stdout.
            subprocess.run(["docker", "logs", "--since", args.since.isoformat(),
                            "--until", args.until.isoformat(), container],
                           stdout=vector.stdin, stderr=subprocess.DEVNULL, check=True)
        vector.stdin.close()
        if vector.wait():
            sys.exit("Vector replay did not finish successfully.")
    print("Replay sent. Confirm the request or trace in /admin/logs before closing the incident.")


if __name__ == "__main__":
    main()
