#!/usr/bin/env python3
"""Poll Deputy open shifts and claim the ones that match, using concurrent waves.

Runs the deputy-mcp stdio server as a child and speaks JSON-RPC to it, so all
claim/preview/overlap logic stays in the MCP server (single source of truth).

Modes
  week  : weekend shifts (Sat/Sun) always qualify; weekday shifts qualify if
          their START falls inside --start-hours, evaluated in --tz.
  slots : claim open shifts whose START falls inside --start-hours in --tz.
  any   : claim every open shift that does not overlap an existing shift.

Writes are enabled for this child only (DEPUTY_ENABLE_UNVERIFIED_WRITES=true),
so interactive MCP calls stay preview-only.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime as dt
import json
import os
import subprocess
import sys
import threading
import time
from zoneinfo import ZoneInfo

ROOT = os.environ.get("DEPUTY_MCP_ROOT", "/opt/data/mcp-servers/deputy-mcp")
ENV_FILE = os.environ.get("DEPUTY_ENV_FILE", "/opt/data/.env")
DEFAULT_LOG = os.environ.get("DEPUTY_AUTOCLAIM_LOG", "/opt/data/logs/deputy-autoclaim.log")

DEFINITIVE_ERROR_MARKERS = (
    "no longer open",
    "overlaps",
    "was not found",
    "already taken",
    "doesn't allow",
    "not yet verified",
    "http 403",
    "http 404",
    "http 409",
)


def log(msg: str, path: str | None = None) -> None:
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    line = f"[{stamp}] {msg}"
    print(line, flush=True)
    if path:
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "a") as fh:
                fh.write(line + "\n")
        except OSError:
            pass


def child_env(enable_writes: bool, env_file: str = ENV_FILE) -> dict[str, str]:
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": os.environ.get("HOME", "/opt/data/home"),
        "LANG": os.environ.get("LANG", "C.UTF-8"),
        "TZ": os.environ.get("TZ", "UTC"),
    }
    try:
        with open(env_file) as fh:
            for raw in fh:
                raw = raw.strip()
                if not raw or raw.startswith("#") or "=" not in raw:
                    continue
                key, val = raw.split("=", 1)
                if key.startswith("DEPUTY_"):
                    env[key] = val.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    env["DEPUTY_ENABLE_UNVERIFIED_WRITES"] = "true" if enable_writes else "false"
    return env


class McpClient:
    """Thread-safe JSON-RPC stdio client supporting concurrent in-flight requests."""

    def __init__(self, env: dict[str, str], cmd: list[str] | None = None, cwd: str | None = None):
        launch_cmd = cmd or ["node", os.path.join(ROOT, "dist/cli.js"), "serve"]
        self.proc = subprocess.Popen(
            launch_cmd,
            cwd=cwd or ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=env,
            text=True,
            bufsize=1,
        )
        self._next_id = 0
        self._lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._pending: dict[int, tuple[threading.Event, dict]] = {}
        self._closed_error: str | None = None
        self._reader = threading.Thread(target=self._read_loop, daemon=True)
        self._reader.start()

    def _read_loop(self) -> None:
        assert self.proc.stdout is not None
        try:
            for line in self.proc.stdout:
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                rid = msg.get("id")
                if isinstance(rid, int):
                    with self._lock:
                        entry = self._pending.get(rid)
                        if entry is not None:
                            ev, box = entry
                            box["msg"] = msg
                            ev.set()
        finally:
            with self._lock:
                self._closed_error = "MCP server closed its stdout"
                for ev, box in self._pending.values():
                    if "msg" not in box:
                        box["error"] = self._closed_error
                        ev.set()

    def _send(self, payload: dict) -> None:
        assert self.proc.stdin is not None
        data = json.dumps(payload) + "\n"
        with self._write_lock:
            self.proc.stdin.write(data)
            self.proc.stdin.flush()

    def request(self, method: str, params: dict | None = None, timeout: float = 90) -> dict:
        ev = threading.Event()
        box: dict = {}
        with self._lock:
            if self._closed_error is not None:
                raise RuntimeError(self._closed_error)
            self._next_id += 1
            rid = self._next_id
            self._pending[rid] = (ev, box)

        try:
            self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}})
            if not ev.wait(timeout):
                raise TimeoutError(method)
        finally:
            with self._lock:
                self._pending.pop(rid, None)

        if "error" in box:
            raise RuntimeError(str(box["error"]))
        msg = box["msg"]
        if "error" in msg:
            raise RuntimeError(str(msg["error"]))
        return msg.get("result", {})

    def initialize(self) -> None:
        self.request(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "deputy-autoclaim", "version": "1.0"},
            },
        )
        self._send({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}})

    def call(self, tool: str, args: dict | None = None, timeout: float = 90) -> tuple[bool, str, dict]:
        res = self.request("tools/call", {"name": tool, "arguments": args or {}}, timeout=timeout)
        text = "\n".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
        return bool(res.get("isError")), text, res.get("structuredContent") or {}

    def close(self) -> None:
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()
        finally:
            if self.proc.stdout:
                self.proc.stdout.close()


def qualifies(shift: dict, mode: str, hours: set[int], tz: ZoneInfo) -> bool:
    """mode 'week': weekend shifts always qualify, weekday shifts only inside `hours`."""
    if mode == "any":
        return True
    start = shift.get("startUnix")
    if not isinstance(start, (int, float)):
        return False
    local = dt.datetime.fromtimestamp(start, tz)
    if mode == "week" and local.weekday() >= 5:  # Sat/Sun: any time of day
        return True
    return local.hour in hours


def intervals_overlap(a_start: float, a_end: float, b_start: float, b_end: float) -> bool:
    """Half-open interval overlap check; adjacent shifts (a_end == b_start) do not overlap."""
    return a_start < b_end and b_start < a_end


def is_definitive_failure(error_text: str) -> bool:
    lower = error_text.lower()
    return any(marker in lower for marker in DEFINITIVE_ERROR_MARKERS)


def select_non_overlapping_wave(
    candidates: list[dict],
    busy_intervals: list[tuple[float, float]],
) -> list[dict]:
    """Greedy interval selection: picks mutually non-overlapping shifts not conflicting with busy_intervals."""
    ordered = sorted(
        candidates,
        key=lambda s: (
            float(s.get("endUnix", 0)),
            float(s.get("startUnix", 0)),
            int(s.get("id", 0)),
        ),
    )
    wave: list[dict] = []
    occupied = list(busy_intervals)
    for shift in ordered:
        start = shift.get("startUnix")
        end = shift.get("endUnix")
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            wave.append(shift)
            continue
        if any(intervals_overlap(start, end, b_start, b_end) for b_start, b_end in occupied):
            continue
        wave.append(shift)
        occupied.append((float(start), float(end)))
    return wave


def claim_wave_concurrently(
    client: McpClient,
    wave: list[dict],
    dry_run: bool,
    max_workers: int = 8,
) -> list[tuple[dict, bool, str]]:
    """Executes a wave of non-overlapping deputy_take_open_shift calls concurrently."""
    if not wave:
        return []

    def _run_one(shift: dict) -> tuple[dict, bool, str]:
        sid = shift["id"]
        mode = shift.get("claimMode", "claim")
        args = {
            "shiftId": sid,
            "confirm": not dry_run,
            "allowOverlap": False,
            "fast": not dry_run,
            "claimMode": mode,
        }
        try:
            is_err, text, _ = client.call("deputy_take_open_shift", args, timeout=60)
            return shift, is_err, text
        except Exception as exc:
            return shift, True, str(exc)

    results: list[tuple[dict, bool, str]] = []
    workers = min(max_workers, len(wave))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_run_one, s) for s in wave]
        for fut in as_completed(futures):
            results.append(fut.result())
    return results


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["week", "slots", "any"], default="week")
    ap.add_argument("--minutes", type=float, default=15.0)
    ap.add_argument("--interval", type=float, default=3.0)
    ap.add_argument("--active-interval", type=float, default=0.75)
    ap.add_argument("--max-workers", type=int, default=8)
    ap.add_argument("--start-hours", default="8,9,15,16")
    ap.add_argument("--tz", default="America/New_York")
    ap.add_argument("--dry-run", action="store_true", help="preview only: confirm=false, writes disabled")
    ap.add_argument("--once", action="store_true", help="single poll, no loop")
    ap.add_argument("--log", default=DEFAULT_LOG)
    args = ap.parse_args()

    hours = {int(h) for h in args.start_hours.split(",") if h.strip()}
    tz = ZoneInfo(args.tz)
    tag = "DRY-RUN " if args.dry_run else ""
    log(
        f"{tag}start mode={args.mode} minutes={args.minutes} interval={args.interval}s "
        f"active_interval={args.active_interval}s hours={sorted(hours)} tz={args.tz}",
        args.log,
    )

    client = McpClient(child_env(enable_writes=not args.dry_run))
    attempts: dict[int, int] = {}
    claimed_intervals: list[tuple[float, float]] = []
    claimed: list[str] = []
    bids: list[str] = []
    errors: list[str] = []
    polls = 0
    consecutive_errors = 0

    try:
        client.initialize()
        err, text, _ = client.call("deputy_auth_status")
        if err or "Not logged in" in text:
            log(f"ABORT not authenticated: {text.strip()[:200]}", args.log)
            return 2

        deadline = time.time() + (0 if args.once else args.minutes * 60)
        while True:
            polls += 1
            saw_open_shifts = False
            try:
                perr, ptext, payload = client.call("deputy_list_open_shifts")
                if perr:
                    raise RuntimeError(ptext.strip()[:300])
                consecutive_errors = 0
                shifts = payload.get("openShifts") or []
                saw_open_shifts = len(shifts) > 0
                matches = [s for s in shifts if qualifies(s, args.mode, hours, tz)]

                if shifts:
                    log(f"poll {polls}: {len(shifts)} open, {len(matches)} match", args.log)
                elif polls == 1:
                    log("poll 1: no open shifts", args.log)

                wave_num = 0
                tried_this_poll: set[int] = set()
                while matches:
                    eligible = [
                        s
                        for s in matches
                        if isinstance(s.get("id"), int)
                        and s["id"] not in tried_this_poll
                        and attempts.get(s["id"], 0) < 3
                        and not s.get("hasOverlap")
                    ]
                    wave = select_non_overlapping_wave(eligible, claimed_intervals)
                    if not wave:
                        break
                    wave_num += 1
                    wave_results = claim_wave_concurrently(
                        client, wave, dry_run=args.dry_run, max_workers=args.max_workers
                    )
                    for shift, is_err, ttext in wave_results:
                        sid = shift["id"]
                        tried_this_poll.add(sid)
                        human = shift.get("humanTime", "?")
                        mode = shift.get("claimMode", "?")
                        if is_err:
                            errors.append(f"#{sid}: {ttext.strip()[:160]}")
                            log(
                                f"wave {wave_num} FAILED #{sid} [{mode}] {human}: {ttext.strip()[:200]}",
                                args.log,
                            )
                            if is_definitive_failure(ttext):
                                attempts[sid] = 99
                            else:
                                attempts[sid] = attempts.get(sid, 0) + 1
                        else:
                            if args.dry_run:
                                log(f"PREVIEW #{sid} [{mode}] {human}: {ttext.strip()[:160]}", args.log)
                            else:
                                s_start = shift.get("startUnix")
                                s_end = shift.get("endUnix")
                                if isinstance(s_start, (int, float)) and isinstance(s_end, (int, float)):
                                    claimed_intervals.append((float(s_start), float(s_end)))
                                if mode == "bid":
                                    bids.append(f"#{sid} {human}")
                                    log(f"BID submitted #{sid} {human}", args.log)
                                else:
                                    claimed.append(f"#{sid} {human}")
                                    log(f"CLAIMED #{sid} {human}: {ttext.strip()[:160]}", args.log)
                            attempts[sid] = 99
            except Exception as exc:  # transient network/API error: keep polling
                consecutive_errors += 1
                log(f"poll {polls} error ({consecutive_errors}): {exc}", args.log)

            sleep_for = args.active_interval if saw_open_shifts else args.interval
            sleep_for += min(consecutive_errors * 2, 27)
            if args.once or time.time() + sleep_for > deadline:
                break
            time.sleep(sleep_for)
    finally:
        client.close()

    summary = (
        f"{tag}done: {polls} polls, claimed={len(claimed)}, bids={len(bids)}, failed={len(errors)}"
    )
    log(summary, args.log)
    if claimed:
        log("claimed: " + "; ".join(claimed), args.log)
    if bids:
        log("bids: " + "; ".join(bids), args.log)
    return 0


if __name__ == "__main__":
    sys.exit(main())
