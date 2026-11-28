"""Read local harness JSONL with monotonic deadlines and owned-process cleanup."""

import json
import queue
import subprocess
import threading
import time


class JsonLines:
    def __init__(self, command, workspace, env):
        self.started = time.perf_counter()
        self.process = subprocess.Popen(
            command, cwd=workspace, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.rows = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            for line in self.process.stdout:
                self.rows.put((time.perf_counter(), line))
        finally:
            self.rows.put(None)

    def receive(self, deadline):
        try:
            record = self.rows.get(timeout=max(0, deadline - time.perf_counter()))
        except queue.Empty as exc:
            raise TimeoutError("Harness protocol response timed out") from exc
        if record is None:
            raise RuntimeError(f"Harness protocol closed (exit {self.process.poll()})")
        timestamp, line = record
        return timestamp, json.loads(line)

    def send(self, row):
        self.process.stdin.write(json.dumps(row, ensure_ascii=False).encode("utf-8") + b"\n")
        self.process.stdin.flush()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=6)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.process.stdout.close()
