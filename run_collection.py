"""Run a full live collection: collector then checker for one cohort/day.

Usage:
    python3 run_collection.py --cohort 2026-10-05 --day 30

The CoinGecko API key is obtained ONLY by reading the key email saved by
the Gmail connector and regex-extracting the CG-... token from it. The key
is NEVER printed, NEVER written to any file (no .env file is created), and
this file contains no key value — only the email path and the regex. The
key is passed to the collector/checker subprocesses via their environment
only, and lives in this process's memory just long enough to do that.

If the collector leg fails, the checker is not run (run it manually once
the collector problem is fixed). Exit code is the failing leg's code.
"""

import argparse
import os
import re
import subprocess
import sys

EMAIL_PATH = os.path.expanduser(
    "~/workspace/email/gmail/c506993c9294c8fd047eb0a8d734781f169666f7a0baeb8f43c705b164f6254c.md")
KEY_RE = re.compile(r"CG-[A-Za-z0-9]+")
PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))


def load_key():
    """Read the key transiently from the saved key email. Never printed."""
    try:
        with open(EMAIL_PATH) as f:
            text = f.read()
    except OSError as e:
        raise SystemExit(f"cannot read key email at {EMAIL_PATH}: {e}")
    m = KEY_RE.search(text)
    if not m:
        raise SystemExit("no CG-... key found in the key email")
    return m.group(0)


def run_step(argv, env):
    print(f"+ {' '.join(argv)}", flush=True)
    proc = subprocess.run(argv, cwd=PROJECT_DIR, env=env)
    return proc.returncode


def main():
    ap = argparse.ArgumentParser(
        description="Live collection: collector then checker for one cohort")
    ap.add_argument("--cohort", required=True, help="cohort week start, YYYY-MM-DD")
    ap.add_argument("--day", type=int, default=30, choices=[7, 30],
                    help="evaluation day: 7 or 30 (default 30)")
    args = ap.parse_args()

    key = load_key()
    print(f"cohort {args.cohort}, day {args.day}: key loaded "
          f"(source: key email, not printed)", flush=True)
    env = dict(os.environ)
    env["COINGECKO_API_KEY"] = key

    rc = run_step([sys.executable, "collector.py",
                   "--cohort", args.cohort, "--dex", "all"], env)
    if rc != 0:
        print(f"collector failed (exit {rc}); checker not run. "
              f"Whatever was collected is kept on disk.", flush=True)
        raise SystemExit(rc)

    rc = run_step([sys.executable, "checker.py",
                   "--cohort", args.cohort, "--day", str(args.day)], env)
    if rc != 0:
        print(f"checker failed (exit {rc}). Snapshots are kept on disk.",
              flush=True)
        raise SystemExit(rc)

    print("collection complete.", flush=True)


if __name__ == "__main__":
    main()
