#!/usr/bin/env python3
"""Room temperatures from the vozduh metrics server, as a nosh panel feed.

nosh writes `open` / `close` on stdin and renders each JSON line printed on
stdout (see nosh's docs/panel-feed.md).

Fetches once at startup, then only while the centre panel is open. Sensors
report about once a minute at different offsets, so while the panel is open
the next fetch lands READING_MARGIN after the last online sensor should have
reported: one request a minute picks up every new reading. Opening the panel
fetches at once only if some sensor has reported since the last fetch, so
closing and reopening costs nothing.

The last HISTORY_WINDOW of readings is kept for the graph. After a fetch that
brings a new reading, only rows newer than the newest one held are requested
from the `metrics` endpoint, and reopening after a long gap backfills.
"""

import json
import os
import select
import sys
import time
import urllib.request
from datetime import datetime, timezone

RECENT_ENDPOINT = "https://vozduh.electrolit.biz/v1/recentMetrics"
# Takes `type`, `from` (RFC 3339, inclusive), and `limit`.
HISTORY_ENDPOINT = "https://vozduh.electrolit.biz/v1/metrics"

TEMPERATURE_TYPE = 1  # 2 is humidity
HISTORY_WINDOW = 60 * 60
HISTORY_LIMIT = 1000  # a full window is about 60 rows per room
SENSOR_PERIOD = 60
READING_MARGIN = 5  # slack for the server to store a reading after it is due
MIN_REFRESH_GAP = 15  # also the retry delay while the server is down
REQUEST_TIMEOUT = 10


def log(message):
    # nosh forwards stderr to its log.
    print(message, file=sys.stderr, flush=True)


def get_json(url):
    with urllib.request.urlopen(url, timeout=REQUEST_TIMEOUT) as response:
        body = json.load(response)
    if not body.get("result"):
        raise RuntimeError("the server reported a failure")
    return body.get("data") or []


def parse_time(text):
    # Go prints `2026-12-14T09:40:02.280472Z`; Python 3.11+ reads it directly.
    return datetime.fromisoformat(text).timestamp()


def format_time(seconds):
    moment = datetime.fromtimestamp(seconds, tz=timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def temperatures(rows):
    for row in rows:
        value = row.get("value")
        if row.get("type") == TEMPERATURE_TYPE and isinstance(value, (int, float)):
            yield row


class Feed:
    def __init__(self):
        self.rooms = None  # [{device_id, name, celsius, recorded_at}], by device id
        self.history = {}  # device id -> [(row id, recorded_at, celsius)], oldest first
        self.due = None  # (any, all) wall-clock times
        self.last_attempt = None  # monotonic
        self.failing = False
        self.printed = None

    # Timing

    def delay(self, wait_all):
        gap = 0.0
        if self.last_attempt is not None:
            gap = max(0.0, MIN_REFRESH_GAP - (time.monotonic() - self.last_attempt))
        until_due = 0.0
        if self.due is not None:
            until_due = max(0.0, self.due[1 if wait_all else 0] - time.time())
        return max(gap, until_due)

    @staticmethod
    def next_due(rooms, fetched_at):
        # A sensor already overdue is offline; counting it would make every
        # panel open refetch.
        online = [
            room["recorded_at"] + SENSOR_PERIOD + READING_MARGIN
            for room in rooms
            if room["recorded_at"] + SENSOR_PERIOD + READING_MARGIN > fetched_at
        ]
        if not online:
            return (fetched_at + SENSOR_PERIOD, fetched_at + SENSOR_PERIOD)
        return (min(online), max(online))

    # Fetching

    def poll(self):
        self.last_attempt = time.monotonic()
        try:
            rooms = [
                {
                    "device_id": row["deviceId"],
                    "name": row["deviceName"],
                    "celsius": float(row["value"]),
                    "recorded_at": parse_time(row["recordedAt"]),
                }
                for row in temperatures(get_json(RECENT_ENDPOINT))
            ]
            rooms.sort(key=lambda room: room["device_id"])
        except Exception as error:  # network, HTTP, JSON, or a missing field
            self.due = None
            if not self.failing:
                log(f"the room temperatures could not be fetched: {error}")
                self.failing = True
                self.rooms = None
        else:
            if self.failing:
                log("the room temperatures are back")
            self.failing = False
            self.rooms = rooms
            self.due = self.next_due(rooms, time.time())
        self.sync_history()
        self.emit()

    def newest(self):
        ends = [samples[-1][1] for samples in self.history.values() if samples]
        return max(ends) if ends else None

    def sync_history(self):
        """Fetches the readings the history is missing, if the last poll saw any."""
        if self.rooms is None:
            return
        cutoff = time.time() - HISTORY_WINDOW
        newest = self.newest()
        behind = any(
            room["recorded_at"] > cutoff and (newest is None or room["recorded_at"] > newest)
            for room in self.rooms
        )
        if behind:
            since = cutoff if newest is None else max(newest, cutoff)
            url = (
                f"{HISTORY_ENDPOINT}?type={TEMPERATURE_TYPE}"
                f"&from={format_time(since)}&limit={HISTORY_LIMIT}"
            )
            try:
                rows = list(temperatures(get_json(url)))
                self.merge(rows, cutoff)
            except Exception as error:
                log(f"the temperature history could not be fetched: {error}")
        self.trim(cutoff)

    def merge(self, rows, cutoff):
        for row in rows:
            recorded_at = parse_time(row["recordedAt"])
            if recorded_at < cutoff:
                continue
            samples = self.history.setdefault(row["deviceId"], [])
            # The inclusive `from` returns the newest held row again.
            if any(held[0] == row["id"] for held in samples):
                continue
            samples.append((row["id"], recorded_at, float(row["value"])))
            samples.sort(key=lambda sample: sample[1])

    def trim(self, cutoff):
        for device_id in list(self.history):
            kept = [sample for sample in self.history[device_id] if sample[1] >= cutoff]
            if kept:
                self.history[device_id] = kept
            else:
                del self.history[device_id]

    # Output

    def emit(self):
        snapshot = {"title": "Temperature", "unit": "°", "window": HISTORY_WINDOW}
        if self.rooms is None:
            snapshot["message"] = "Not Available"
            snapshot["cards"] = []
        else:
            snapshot["cards"] = [
                {
                    "id": str(room["device_id"]),
                    "label": room["name"],
                    "value": f"{room['celsius']:.1f}°",
                    "tooltip": f"{room['name']}: {room['celsius']:.1f} °C",
                    "history": [
                        [at, celsius]
                        for _, at, celsius in self.history.get(room["device_id"], [])
                    ],
                }
                for room in self.rooms
            ]
        line = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
        if line != self.printed:
            print(line, flush=True)
            self.printed = line


class Lines:
    """Reads stdin lines with a timeout. Reads the raw fd, because a buffered
    `readline` can hold a second line where `select` no longer sees it."""

    def __init__(self):
        self.fd = sys.stdin.fileno()
        self.buffer = b""

    def next(self, timeout):
        """A line, None on timeout, or raises EOFError."""
        deadline = None if timeout is None else time.monotonic() + timeout
        while b"\n" not in self.buffer:
            remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
            ready, _, _ = select.select([self.fd], [], [], remaining)
            if not ready:
                return None
            chunk = os.read(self.fd, 4096)
            if not chunk:
                raise EOFError
            self.buffer += chunk
        line, _, self.buffer = self.buffer.partition(b"\n")
        return line.decode(errors="replace").strip()


def main():
    feed = Feed()
    lines = Lines()
    panel_open = False
    feed.poll()
    while True:
        timeout = feed.delay(wait_all=True) if panel_open else None
        try:
            line = lines.next(timeout)
        except EOFError:
            return  # nosh is shutting down
        if line is None:
            feed.poll()
        elif line == "open":
            panel_open = True
            if feed.delay(wait_all=False) == 0:
                feed.poll()
        elif line == "close":
            panel_open = False
        # Other lines are for newer versions of nosh.


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
