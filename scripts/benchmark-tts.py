"""Compare two already-running local Taffy services; never changes app config.

Run with the existing TTS venv's Python. Warm up both texts on both services,
then measure alternating requests. GPU figures describe the entire board,
including both resident models and other applications, not either model alone.
"""

from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import http.client
from io import BytesIO
import json
import os
from pathlib import Path
import socket
import statistics
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit
import uuid
import wave

import numpy as np


TEXTS = [
    ("short", "今天天气很好，我们一起出去散步吧。"),
    ("long", "早上好，今天我们一起整理一下本周的计划。先把最重要的工作列出来，再给每件事安排合适的时间。中午记得按时吃饭，下午可以留出一会儿散步和休息。遇到困难时不要着急，把问题拆成几个小步骤，认真完成就好。晚上再回顾今天的收获，明天继续慢慢进步。"),
]
MATCHED_PARAMS = {"sdp_ratio": 0.2, "noise_scale": 0.6, "noise_scale_w": 0.8, "length_scale": 1}
GPU_SCOPE = "Whole GPU board: both resident TTS services, desktop and other processes are included; these figures cannot be attributed to one model."
MAX_RESPONSE_BYTES = 64 * 1024 * 1024


def request(url, timeout, payload=None):
    """Bound the complete connection/send/response operation with a watchdog."""
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"Invalid HTTP URL: {url}")
    connection_type = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    connection = connection_type(parsed.hostname, parsed.port, timeout=timeout)
    expired = threading.Event()
    active_socket = [None]

    def interrupt():
        expired.set()
        current = active_socket[0] or connection.sock
        if current is not None:
            try:
                current.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        connection.close()

    watchdog = threading.Timer(timeout, interrupt)
    watchdog.daemon = True
    started = time.perf_counter()
    watchdog.start()
    try:
        connection.connect()
        active_socket[0] = connection.sock
        if expired.is_set():
            raise TimeoutError("Request deadline reached")
        target = parsed.path or "/"
        if parsed.query:
            target += "?" + parsed.query
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {} if body is None else {"Content-Type": "application/json; charset=utf-8"}
        connection.request("GET" if payload is None else "POST", target, body=body, headers=headers)
        response = connection.getresponse()
        chunks = []
        received = 0
        while True:
            chunk = response.read(min(65536, MAX_RESPONSE_BYTES - received + 1))
            if not chunk:
                break
            chunks.append(chunk)
            received += len(chunk)
            if received > MAX_RESPONSE_BYTES:
                raise ValueError("HTTP response exceeds the 64 MiB safety limit")
        if expired.is_set():
            raise TimeoutError("Request deadline reached")
        data = b"".join(chunks)
        if not 200 <= response.status < 300:
            raise RuntimeError(f"HTTP {response.status} from {url}: {data[:1000].decode('utf-8', errors='replace')}")
        return data, time.perf_counter() - started
    except Exception as error:
        if expired.is_set() or isinstance(error, TimeoutError):
            raise TimeoutError(f"Request exceeded its {timeout:.2f}s total timeout: {url}") from error
        raise
    finally:
        watchdog.cancel()
        connection.close()


def inspect_wav(data, expected_sample_rate):
    with wave.open(BytesIO(data), "rb") as audio:
        channels, width, rate, frames = audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getnframes()
        if channels != 1 or width != 2 or audio.getcomptype() != "NONE":
            raise ValueError(f"Expected mono PCM16 WAV; received channels={channels}, sample_width={width}")
        if rate != expected_sample_rate:
            raise ValueError(f"Unexpected sample rate {rate}; expected {expected_sample_rate}")
        pcm = audio.readframes(frames)
        if not frames or len(pcm) != frames * channels * width:
            raise ValueError("WAV is empty or contains incomplete sample frames")
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    peak = float(np.max(np.abs(samples)))
    if not np.isfinite(samples).all() or peak == 0:
        raise ValueError("WAV contains invalid samples or only silence")
    return {"sample_rate": rate, "channels": channels, "sample_bits": width * 8,
            "frames": frames, "audio_seconds": frames / rate, "peak_amplitude": peak}


class GpuSampler:
    """Read nvidia-smi's 100 ms CSV stream without screenshots or a busy loop."""

    def __init__(self):
        self.process = None
        self.thread = None
        self.samples = []
        self.diagnostics = []
        self.error = None
        self.lock = threading.Lock()
        self.first_sample = threading.Event()
        self.started = time.perf_counter()

    def start(self):
        command = ["nvidia-smi", "--query-gpu=index,uuid,name,memory.used,memory.total,utilization.gpu",
                   "--format=csv,noheader,nounits", "-lms", "100"]
        try:
            self.process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                            text=True, encoding="utf-8", errors="replace", bufsize=1,
                                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError as error:
            self.error = f"Could not start nvidia-smi: {error}"
            return
        self.thread = threading.Thread(target=self._read, daemon=True)
        self.thread.start()
        self.first_sample.wait(3)
        with self.lock:
            # Discard startup/idle samples so reported values cover the load loop.
            self.samples.clear()
            self.started = time.perf_counter()

    def _read(self):
        for line in self.process.stdout:
            fields = next(csv.reader([line]))
            try:
                if len(fields) != 6:
                    raise ValueError("not a GPU sample")
                index, gpu_uuid, name, used, total, utilization = (field.strip() for field in fields)
                sample = {"gpu_index": int(index), "gpu_uuid": gpu_uuid, "gpu_name": name,
                          "memory_used_mib": float(used), "memory_total_mib": float(total),
                          "gpu_utilization_percent": None if utilization == "N/A" else float(utilization)}
                with self.lock:
                    sample["elapsed_seconds"] = time.perf_counter() - self.started
                    self.samples.append(sample)
                self.first_sample.set()
            except ValueError:
                if len(self.diagnostics) < 10:
                    self.diagnostics.append(line.strip())

    def stop(self):
        if self.process is not None:
            if self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait(timeout=3)
            if self.thread is not None:
                self.thread.join(timeout=3)
            if self.process.stdout is not None:
                self.process.stdout.close()

    def summarize(self, csv_path):
        with self.lock:
            samples = list(self.samples)
        if samples:
            with csv_path.open("w", encoding="utf-8", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=list(samples[0]))
                writer.writeheader()
                writer.writerows(samples)
        devices = []
        for gpu_uuid in sorted({sample["gpu_uuid"] for sample in samples}):
            rows = [sample for sample in samples if sample["gpu_uuid"] == gpu_uuid]
            utilization = [row["gpu_utilization_percent"] for row in rows if row["gpu_utilization_percent"] is not None]
            devices.append({"gpu_index": rows[0]["gpu_index"], "gpu_uuid": gpu_uuid, "gpu_name": rows[0]["gpu_name"],
                            "samples": len(rows), "memory_total_mib": rows[0]["memory_total_mib"],
                            "memory_used_mean_mib": statistics.fmean(row["memory_used_mib"] for row in rows),
                            "memory_used_peak_mib": max(row["memory_used_mib"] for row in rows),
                            "gpu_utilization_mean_percent": statistics.fmean(utilization) if utilization else None,
                            "gpu_utilization_peak_percent": max(utilization) if utilization else None})
        return {"scope": GPU_SCOPE, "requested_sample_interval_ms": 100, "devices": devices,
                "samples_csv": str(csv_path) if samples else None,
                "error": self.error or (None if samples else "No GPU samples captured; " + "; ".join(self.diagnostics))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--old-url", default="http://127.0.0.1:9880/tts")
    parser.add_argument("--new-url", default="http://127.0.0.1:9881/tts")
    parser.add_argument("--runs", type=int, default=3, help="Measured repetitions per text and service; at least 3")
    parser.add_argument("--matched-params", action="store_true", help="Override both services with SDP=.2/noise=.6/noise_w=.8/length=1")
    parser.add_argument("--load-seconds", type=float, default=8, help="Continuous requests per service with GPU sampling; normally 5 or 8, 0 disables")
    parser.add_argument("--request-timeout", type=float, default=120)
    parser.add_argument("--total-timeout", type=float, default=600)
    parser.add_argument("--sample-rate", type=int, default=44100)
    parser.add_argument("--output-dir", type=Path, default=Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "agent-taffy" / "tts-v23" / "comparison")
    args = parser.parse_args()
    if args.runs < 3:
        parser.error("--runs must be at least 3")
    if not all(np.isfinite(value) and value > 0 for value in (args.request_timeout, args.total_timeout)):
        parser.error("Timeouts must be finite positive seconds")
    if not np.isfinite(args.load_seconds) or args.load_seconds < 0 or args.sample_rate <= 0:
        parser.error("--load-seconds must be finite and nonnegative; --sample-rate must be positive")
    for name, text in TEXTS:
        if not text.strip() or len(text) > 500:
            parser.error(f"{name} text must contain 1 to 500 characters")
    timestamp = datetime.now(timezone.utc)
    directory = args.output_dir.expanduser().resolve() / (timestamp.strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:6])
    directory.mkdir(parents=True, exist_ok=False)
    deadline = time.perf_counter() + args.total_timeout
    services = [("old", args.old_url), ("v23", args.new_url)]
    results = {"status": "running", "started_at_utc": timestamp.isoformat(), "output_directory": str(directory),
               "parameter_mode": "matched" if args.matched_params else "service_defaults",
               "request_parameters": MATCHED_PARAMS if args.matched_params else {},
               "note": "Speaker and language are omitted to retain each service's defaults. All text/service pairs are warmed once before measurements. Latency includes the entire HTTP request and WAV download, excludes disk writes.",
               "gpu_memory_scope": GPU_SCOPE, "services": {},
               "texts": [{"id": name, "text": text, "characters_including_punctuation": len(text),
                          "han_characters": sum("\u4e00" <= character <= "\u9fff" for character in text)} for name, text in TEXTS],
               "warmup": [], "measurements": [], "summary": [], "load_tests": []}

    def timeout():
        remaining = deadline - time.perf_counter()
        if remaining <= 0:
            raise TimeoutError("Overall benchmark deadline reached")
        return min(args.request_timeout, remaining)

    def synthesize(service, url, name, text, filename=None):
        payload = {"text": text, **(MATCHED_PARAMS if args.matched_params else {})}
        data, elapsed = request(url, timeout(), payload)
        info = inspect_wav(data, args.sample_rate)
        record = {"service": service, "text_id": name, "request_seconds": elapsed,
                  "rtf": elapsed / info["audio_seconds"], **info}
        if filename:
            target = directory / filename
            target.write_bytes(data)
            record["wav_path"] = str(target)
        return record, data

    exit_code = 0
    try:
        for service, url in services:
            parsed = urlsplit(url)
            health_url = parsed._replace(path=parsed.path.rsplit("/", 1)[0] + "/health", query="", fragment="").geturl()
            raw, _ = request(health_url, timeout())
            health = json.loads(raw)
            if health.get("service") != "agent-taffy-tts" or health.get("ready") is not True:
                raise RuntimeError(f"Service is not ready: {url}: {health}")
            if health.get("sample_rate") != args.sample_rate:
                raise RuntimeError(f"Health sample rate differs from --sample-rate: {url}: {health}")
            results["services"][service] = {"url": url, "health": health}
        for name, text in TEXTS:
            for service, url in services:
                print(f"Warmup {service}/{name}", file=sys.stderr, flush=True)
                record, _ = synthesize(service, url, name, text, f"{service}-{name}-warmup.wav")
                results["warmup"].append(record)
        for run in range(1, args.runs + 1):
            for name, text in TEXTS:
                for service, url in services if run % 2 else reversed(services):
                    print(f"Measure {service}/{name} {run}/{args.runs}", file=sys.stderr, flush=True)
                    record, _ = synthesize(service, url, name, text, f"{service}-{name}-{run}.wav")
                    results["measurements"].append({"run": run, **record})
        for service, _ in services:
            for name, _ in TEXTS:
                rows = [row for row in results["measurements"] if row["service"] == service and row["text_id"] == name]
                results["summary"].append({"service": service, "text_id": name, "runs": len(rows),
                                           "request_seconds_median": statistics.median(row["request_seconds"] for row in rows),
                                           "audio_seconds_median": statistics.median(row["audio_seconds"] for row in rows),
                                           "rtf_median": statistics.median(row["rtf"] for row in rows),
                                           "sample_rate": args.sample_rate})
        if args.load_seconds:
            name, text = TEXTS[-1]
            for service, url in services:
                sampler = GpuSampler()
                load = {"service": service, "text_id": name, "requested_seconds": args.load_seconds, "requests": 0}
                results["load_tests"].append(load)
                print(f"Continuous load {service} for at least {args.load_seconds:g}s", file=sys.stderr, flush=True)
                try:
                    sampler.start()
                    started = time.perf_counter()
                    last_audio = None
                    while time.perf_counter() - started < args.load_seconds:
                        _, last_audio = synthesize(service, url, name, text)
                        load["requests"] += 1
                    load["actual_seconds"] = time.perf_counter() - started
                    if last_audio:
                        target = directory / f"{service}-load-last.wav"
                        target.write_bytes(last_audio)
                        load["last_wav_path"] = str(target)
                finally:
                    sampler.stop()
                    load["gpu"] = sampler.summarize(directory / f"{service}-gpu.csv")
                if load["gpu"]["error"]:
                    exit_code = 2
        results["status"] = "ok" if exit_code == 0 else "partial"
    except BaseException as error:
        results["status"] = "failed"
        results["error"] = f"{type(error).__name__}: {error}"
        exit_code = 130 if isinstance(error, KeyboardInterrupt) else 1
    results["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
    rendered = json.dumps(results, ensure_ascii=False, indent=2, allow_nan=False)
    (directory / "results.json").write_text(rendered, encoding="utf-8")
    print(rendered, flush=True)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
