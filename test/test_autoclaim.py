import datetime as dt
import os
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import deputy_autoclaim as ac  # noqa: E402


class TestQualifies(unittest.TestCase):
    def setUp(self) -> None:
        self.tz = ZoneInfo("America/New_York")
        self.hours = {8, 9, 15, 16}

    def _ts(self, y: int, m: int, d: int, h: int, minute: int = 0) -> int:
        return int(dt.datetime(y, m, d, h, minute, tzinfo=self.tz).timestamp())

    def test_12_et_boundary_cases(self) -> None:
        # 2026-12-09 is Wednesday (weekday), 2026-12-12 is Saturday, 2026-12-13 is Sunday
        cases = [
            # (label, timestamp, mode, expected)
            ("wed 07:59 excluded", self._ts(2026, 12, 9, 7, 59), "week", False),
            ("wed 08:00 included", self._ts(2026, 12, 9, 8, 0), "week", True),
            ("wed 09:59 included", self._ts(2026, 12, 9, 9, 59), "week", True),
            ("wed 10:00 excluded", self._ts(2026, 12, 9, 10, 0), "week", False),
            ("wed 14:59 excluded", self._ts(2026, 12, 9, 14, 59), "week", False),
            ("wed 15:00 included", self._ts(2026, 12, 9, 15, 0), "week", True),
            ("wed 16:59 included", self._ts(2026, 12, 9, 16, 59), "week", True),
            ("wed 17:00 excluded", self._ts(2026, 12, 9, 17, 0), "week", False),
            ("sat 03:00 included in week", self._ts(2026, 12, 12, 3, 0), "week", True),
            ("sun 22:30 included in week", self._ts(2026, 12, 13, 22, 30), "week", True),
            ("sat 03:00 excluded in slots", self._ts(2026, 12, 12, 3, 0), "slots", False),
            ("wed 12:00 included in any", self._ts(2026, 12, 9, 12, 0), "any", True),
        ]
        for label, ts, mode, expected in cases:
            with self.subTest(label=label):
                self.assertEqual(ac.qualifies({"startUnix": ts}, mode, self.hours, self.tz), expected)


class TestMcpClientMultiplexing(unittest.TestCase):
    def test_concurrent_out_of_order_responses(self) -> None:
        mock_server = (
            "import json, sys, time, threading\n"
            "lock = threading.Lock()\n"
            "def handle(line):\n"
            "    msg = json.loads(line)\n"
            "    rid = msg.get('id')\n"
            "    if rid is None: return\n"
            "    if msg.get('method') == 'initialize':\n"
            "        res = {'protocolVersion': '2024-11-05', 'capabilities': {}}\n"
            "    else:\n"
            "        sid = msg['params']['arguments']['shiftId']\n"
            "        time.sleep(0.05 if sid % 2 == 0 else 0.01)\n"
            "        res = {'isError': False, 'content': [{'type': 'text', 'text': f'ok-{sid}'}], 'structuredContent': {'sid': sid}}\n"
            "    with lock:\n"
            "        sys.stdout.write(json.dumps({'jsonrpc': '2.0', 'id': rid, 'result': res}) + '\\n')\n"
            "        sys.stdout.flush()\n"
            "for line in sys.stdin:\n"
            "    threading.Thread(target=handle, args=(line,), daemon=True).start()\n"
        )
        client = ac.McpClient(
            env=dict(os.environ),
            cmd=[sys.executable, "-u", "-c", mock_server],
            cwd=os.getcwd(),
        )
        try:
            client.initialize()
            shift_ids = [10, 11, 12, 13, 14]
            with ThreadPoolExecutor(max_workers=5) as pool:
                results = list(
                    pool.map(
                        lambda sid: client.call("deputy_take_open_shift", {"shiftId": sid}),
                        shift_ids,
                    )
                )
            for sid, (is_err, text, sc) in zip(shift_ids, results):
                self.assertFalse(is_err)
                self.assertEqual(text, f"ok-{sid}")
                self.assertEqual(sc["sid"], sid)
        finally:
            client.close()


class TestWavePartitioningAndFallback(unittest.TestCase):
    def test_no_self_overlap_in_wave_1_and_immediate_wave_2_fallback(self) -> None:
        # Sat shift A (100..200) overlaps Sat shift B (150..250); Sun shift C (300..400) does not.
        sat_a = {"id": 1, "startUnix": 100, "endUnix": 200, "claimMode": "claim"}
        sat_b = {"id": 2, "startUnix": 150, "endUnix": 250, "claimMode": "claim"}
        sun_c = {"id": 3, "startUnix": 300, "endUnix": 400, "claimMode": "bid"}

        claimed_intervals: list[tuple[float, float]] = []
        wave1 = ac.select_non_overlapping_wave([sat_a, sat_b, sun_c], claimed_intervals)
        # Earliest-finishing greedy picks sat_a (ends 200) and sun_c (300..400), skipping sat_b
        self.assertEqual([s["id"] for s in wave1], [1, 3])

        # Simulate sat_a failing ("already taken") and sun_c succeeding
        class FakeClient:
            def __init__(self) -> None:
                self.calls: list[tuple[int, dict]] = []
                self._lock = threading.Lock()

            def call(self, tool: str, args: dict | None = None, timeout: float = 90):
                assert args is not None
                with self._lock:
                    self.calls.append((args["shiftId"], args))
                if args["shiftId"] == 1:
                    return True, "Open shift #1 was not found or was already taken.", {}
                return False, "ok", {"confirmed": True}

        fake = FakeClient()
        res1 = ac.claim_wave_concurrently(fake, wave1, dry_run=False, max_workers=4)  # type: ignore[arg-type]
        attempts: dict[int, int] = {}
        for shift, is_err, err_text in res1:
            if is_err:
                attempts[shift["id"]] = 99 if ac.is_definitive_failure(err_text) else 1
            else:
                claimed_intervals.append((shift["startUnix"], shift["endUnix"]))
                attempts[shift["id"]] = 99

        # Wave 2 should immediately pick sat_b (id=2) because sat_a failed and sat_b doesn't overlap sun_c
        eligible2 = [s for s in [sat_a, sat_b, sun_c] if attempts.get(s["id"], 0) < 3]
        wave2 = ac.select_non_overlapping_wave(eligible2, claimed_intervals)
        self.assertEqual([s["id"] for s in wave2], [2])

        res2 = ac.claim_wave_concurrently(fake, wave2, dry_run=False, max_workers=4)  # type: ignore[arg-type]
        self.assertEqual(len(res2), 1)
        self.assertFalse(res2[0][1])  # sat_b succeeded
        # Verify fast=True and claimMode were forwarded
        by_id = {sid: args for sid, args in fake.calls}
        self.assertTrue(by_id[1]["fast"])
        self.assertEqual(by_id[1]["claimMode"], "claim")
        self.assertEqual(by_id[3]["claimMode"], "bid")

    def test_worker_exception_does_not_drop_sibling_results(self) -> None:
        class FlakyClient:
            def call(self, tool: str, args: dict | None = None, timeout: float = 90):
                assert args is not None
                if args["shiftId"] == 10:
                    raise TimeoutError("simulated timeout")
                return False, "Assigned!", {"confirmed": True}

        wave = [
            {"id": 10, "startUnix": 100, "endUnix": 200, "claimMode": "claim"},
            {"id": 20, "startUnix": 300, "endUnix": 400, "claimMode": "claim"},
        ]
        results = ac.claim_wave_concurrently(FlakyClient(), wave, dry_run=False, max_workers=2)  # type: ignore[arg-type]
        by_id = {s["id"]: (is_err, text) for s, is_err, text in results}
        self.assertTrue(by_id[10][0])
        self.assertIn("simulated timeout", by_id[10][1])
        self.assertFalse(by_id[20][0])
        self.assertEqual(by_id[20][1], "Assigned!")


if __name__ == "__main__":
    unittest.main()
