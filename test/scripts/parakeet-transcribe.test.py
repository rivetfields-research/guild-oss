#!/usr/bin/env python3
"""Socket-boundary proof with a fake model; no model download or GPU is required."""

from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import socket
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/parakeet-transcribe.py"
SPEC = importlib.util.spec_from_file_location("parakeet_transcribe", SCRIPT)
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class FakeModel:
    def __init__(self):
        self.inputs = []

    def transcribe(self, filename):
        audio = Path(filename).read_bytes()
        self.inputs.append(audio)
        if audio == b"failure":
            raise RuntimeError("private audio diagnostic must never reach logs")
        return SimpleNamespace(text=audio.decode())


class WarmParakeetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="pk-", dir="/tmp")
        cls.root = Path(cls.directory.name)
        cls.socket_path = cls.root / "stt.sock"
        cls.model = FakeModel()
        with patch.object(module, "load_model", return_value=cls.model) as loader:
            cls.server = module.ParakeetServer(cls.socket_path, "unused-fixture-model")
            cls.loads = loader.call_count
        cls.log = io.StringIO()

        def run_server():
            with redirect_stderr(cls.log):
                cls.server.serve_forever()

        cls.thread = threading.Thread(target=run_server)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.stop()
        cls.thread.join(timeout=2)
        if cls.thread.is_alive():
            raise AssertionError("Local service did not shut down")
        if cls.socket_path.exists():
            raise AssertionError("Local service did not clean up its socket")
        cls.directory.cleanup()

    def audio(self, text):
        path = self.root / "input.audio"
        path.write_bytes(text.encode())
        return path

    def test_reuses_one_model_for_distinct_requests_and_keeps_cli_stdout_clean(self):
        before = module.request(self.socket_path)["completed"]
        first = module.request(self.socket_path, self.audio("First draft sentence."))
        self.assertEqual(first["text"], "First draft sentence.")
        output, timing = io.StringIO(), io.StringIO()
        with redirect_stdout(output), redirect_stderr(timing):
            status = module.main(
                [
                    "transcribe",
                    str(self.audio("Second draft sentence.")),
                    "--socket",
                    str(self.socket_path),
                    "--timings",
                ]
            )
        self.assertEqual(status, 0)
        self.assertEqual(output.getvalue(), "Second draft sentence.\n")
        self.assertIn("inference_ms=", timing.getvalue())
        self.assertEqual(self.loads, 1)
        self.assertEqual(module.request(self.socket_path)["completed"], before + 2)
        self.assertEqual(list(self.root.glob("*.wav")), [])

    def test_failure_does_not_poison_next_dictation_or_log_audio_content(self):
        with self.assertRaisesRegex(ValueError, "Local transcription failed"):
            module.request(self.socket_path, self.audio("failure"))
        result = module.request(self.socket_path, self.audio("Recovered draft."))
        self.assertEqual(result["text"], "Recovered draft.")
        self.assertNotIn("private audio diagnostic", self.log.getvalue())
        self.assertNotIn("Recovered draft", self.log.getvalue())

    def test_oversized_protocol_request_is_rejected_before_inference(self):
        before = len(self.model.inputs)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.connect(str(self.socket_path))
            connection.sendall(
                json.dumps({"bytes": module.MAX_AUDIO_BYTES + 1}).encode() + b"\n"
            )
            response = module.read_line(connection, 1024, module.time.monotonic() + 2)
        self.assertFalse(response["ok"])
        self.assertEqual(len(self.model.inputs), before)
        self.assertTrue(module.request(self.socket_path)["ok"])

    def test_disconnect_during_upload_does_not_block_following_client(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.connect(str(self.socket_path))
            connection.sendall(b'{"bytes":100}\nshort')
        result = module.request(self.socket_path, self.audio("Complete upload."))
        self.assertEqual(result["text"], "Complete upload.")

    def test_serializes_queued_clients_using_the_same_model(self):
        entered, release, second_entered = (
            threading.Event(),
            threading.Event(),
            threading.Event(),
        )

        class SerialModel:
            def transcribe(self, filename):
                audio = Path(filename).read_bytes()
                if audio == b"first":
                    entered.set()
                    if not release.wait(2):
                        raise RuntimeError("Test did not release first inference")
                else:
                    second_entered.set()
                return SimpleNamespace(text=audio.decode())

        original = self.server.model
        self.server.model = SerialModel()
        try:
            with socket.socket(
                socket.AF_UNIX, socket.SOCK_STREAM
            ) as first, socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as second:
                first.connect(str(self.socket_path))
                first.sendall(b'{"bytes":5}\nfirst')
                self.assertTrue(entered.wait(2))
                second.connect(str(self.socket_path))
                second.sendall(b'{"bytes":6}\nsecond')
                self.assertFalse(
                    second_entered.wait(0.05), "Shared model ran concurrently"
                )
                release.set()
                one = module.read_line(first, 1024, module.time.monotonic() + 2)
                two = module.read_line(second, 1024, module.time.monotonic() + 2)
                self.assertEqual((one["text"], two["text"]), ("first", "second"))
        finally:
            release.set()
            self.server.model = original

    def test_socket_and_directory_are_private(self):
        self.assertEqual(self.root.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.socket_path.stat().st_mode & 0o777, 0o600)
        with tempfile.TemporaryDirectory(prefix="pk-", dir="/tmp") as directory:
            Path(directory).chmod(0o755)
            with patch.object(module, "load_model") as loader:
                with self.assertRaisesRegex(ValueError, "mode 0700"):
                    module.ParakeetServer(Path(directory) / "stt.sock", "unused")
                loader.assert_not_called()

    def test_unavailable_service_is_actionable_and_is_not_implicitly_started(self):
        with self.assertRaisesRegex(ValueError, "start it with the serve command"):
            module.request(self.root / "absent.sock", self.audio("Unsubmitted audio."))
        self.assertFalse((self.root / "absent.sock").exists())


if __name__ == "__main__":
    unittest.main()
