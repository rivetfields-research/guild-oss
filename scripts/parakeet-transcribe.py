#!/usr/bin/env python3
"""Keep a local Parakeet model loaded behind the existing audio CLI contract."""

import argparse
import json
import os
from pathlib import Path
import signal
import socket
import stat
import sys
import tempfile
import time

MAX_AUDIO_BYTES = 20 * 1024 * 1024
MAX_RESPONSE_BYTES = 256 * 1024
REQUEST_TIMEOUT_SECONDS = 10
CLIENT_TIMEOUT_SECONDS = 90


def read_line(connection, limit, deadline):
    line = bytearray()
    while len(line) <= limit:
        connection.settimeout(max(0.001, deadline - time.monotonic()))
        if time.monotonic() >= deadline:
            raise TimeoutError("Local transcription request timed out")
        byte = connection.recv(1)
        if not byte:
            raise ValueError("Incomplete local transcription response")
        if byte == b"\n":
            return json.loads(line)
        line.extend(byte)
    raise ValueError("Local transcription message exceeds its size limit")


def read_audio(connection, size, deadline):
    chunks = bytearray()
    while len(chunks) < size:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Local audio upload timed out")
        connection.settimeout(remaining)
        chunk = connection.recv(min(65536, size - len(chunks)))
        if not chunk:
            raise ValueError("Incomplete local audio upload")
        chunks.extend(chunk)
    return chunks


def send_response(connection, response):
    encoded = json.dumps(response, ensure_ascii=False).encode() + b"\n"
    if len(encoded) > MAX_RESPONSE_BYTES:
        raise ValueError("Local transcription response exceeds 256 KiB")
    connection.settimeout(REQUEST_TIMEOUT_SECONDS)
    connection.sendall(encoded)


def load_model(model_directory):
    # This helper is intentionally offline: loading must never download weights.
    os.environ["HF_HUB_OFFLINE"] = "1"
    import mlx.core as mx
    from parakeet_mlx import from_pretrained

    directory = Path(model_directory).expanduser().resolve(strict=True)
    if not directory.is_dir():
        raise ValueError("--model must point to an existing local model directory")
    model = from_pretrained(str(directory))
    mx.eval(model.parameters())
    return model


class ParakeetServer:
    """One model and one inference at a time; the socket is accessible only locally."""

    def __init__(self, socket_path, model_directory):
        self.path = Path(socket_path).expanduser().absolute()
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory = self.path.parent.stat()
        if directory.st_uid != os.getuid() or stat.S_IMODE(directory.st_mode) != 0o700:
            raise ValueError("The socket directory must be owned by you with mode 0700")
        if self.path.exists() or self.path.is_symlink():
            raise ValueError(
                "Socket already exists; verify its service has stopped before removing it"
            )
        started = time.monotonic()
        self.model = load_model(model_directory)
        self.load_ms = round((time.monotonic() - started) * 1000, 2)
        self.completed = 0
        self.stopping = False
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            self.listener.bind(str(self.path))
            self.path.chmod(0o600)
            self.listener.listen(1)
            self.listener.settimeout(0.25)
        except Exception:
            self.listener.close()
            raise

    def stop(self, *_args):
        self.stopping = True

    def close(self):
        self.listener.close()
        self.path.unlink(missing_ok=True)

    def handle(self, connection):
        deadline = time.monotonic() + REQUEST_TIMEOUT_SECONDS
        header = read_line(connection, 1024, deadline)
        if header == {"operation": "status"}:
            send_response(
                connection,
                {"ok": True, "loadMs": self.load_ms, "completed": self.completed},
            )
            return
        size = header.get("bytes") if isinstance(header, dict) else None
        if type(size) is not int or not 0 < size <= MAX_AUDIO_BYTES:
            raise ValueError("Audio must contain between 1 byte and 20 MiB")
        audio = read_audio(connection, size, deadline)
        # The request carries bytes, not a path the service could read on behalf of another client.
        with tempfile.NamedTemporaryFile(
            dir=self.path.parent, suffix=".wav"
        ) as audio_file:
            audio_file.write(audio)
            audio_file.flush()
            started = time.monotonic()
            text = self.model.transcribe(audio_file.name).text
            elapsed_ms = round((time.monotonic() - started) * 1000, 2)
        if not isinstance(text, str):
            raise ValueError("Local model returned an invalid transcript")
        self.completed += 1
        send_response(
            connection, {"ok": True, "text": text.strip(), "inferenceMs": elapsed_ms}
        )
        print(
            f"parakeet inference_ms={elapsed_ms} audio_bytes={size}",
            file=sys.stderr,
            flush=True,
        )

    def serve_forever(self):
        print(f"parakeet ready load_ms={self.load_ms}", file=sys.stderr, flush=True)
        try:
            while not self.stopping:
                try:
                    connection, _ = self.listener.accept()
                except socket.timeout:
                    continue
                with connection:
                    try:
                        self.handle(connection)
                    except Exception as error:
                        print(
                            f"parakeet request_failed type={type(error).__name__}",
                            file=sys.stderr,
                            flush=True,
                        )
                        try:
                            send_response(
                                connection,
                                {
                                    "ok": False,
                                    "error": "Local transcription failed; check the Parakeet service and audio format.",
                                },
                            )
                        except OSError:
                            pass
        finally:
            self.close()


def request(socket_path, audio_path=None):
    header = {"operation": "status"}
    audio = b""
    if audio_path is not None:
        with open(audio_path, "rb") as audio_file:
            audio = audio_file.read(MAX_AUDIO_BYTES + 1)
        if not 0 < len(audio) <= MAX_AUDIO_BYTES:
            raise ValueError("Audio must contain between 1 byte and 20 MiB")
        header = {"bytes": len(audio)}
    deadline = time.monotonic() + CLIENT_TIMEOUT_SECONDS
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(CLIENT_TIMEOUT_SECONDS)
        try:
            connection.connect(str(Path(socket_path).expanduser()))
        except OSError as error:
            raise ValueError(
                "Local Parakeet service is unavailable; start it with the serve command"
            ) from error
        connection.sendall(json.dumps(header).encode() + b"\n" + audio)
        response = read_line(connection, MAX_RESPONSE_BYTES, deadline)
    if not isinstance(response, dict) or response.get("ok") is not True:
        raise ValueError(
            "Local transcription failed; check the Parakeet service and audio format"
        )
    return response


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    server_parser = commands.add_parser(
        "serve", help="load a local model and serve until stopped"
    )
    server_parser.add_argument(
        "--model", required=True, help="existing local Parakeet model directory"
    )
    server_parser.add_argument("--socket", required=True)
    client_parser = commands.add_parser(
        "transcribe", help="print only the transcription to stdout"
    )
    client_parser.add_argument("audio")
    client_parser.add_argument("--socket", required=True)
    client_parser.add_argument(
        "--timings", action="store_true", help="print inference timing to stderr"
    )
    status_parser = commands.add_parser(
        "status", help="report readiness without transcribing audio"
    )
    status_parser.add_argument("--socket", required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "serve":
            server = ParakeetServer(args.socket, args.model)
            signal.signal(signal.SIGTERM, server.stop)
            signal.signal(signal.SIGINT, server.stop)
            server.serve_forever()
        elif args.command == "status":
            print(json.dumps(request(args.socket)))
        else:
            response = request(args.socket, args.audio)
            text = response.get("text")
            if not isinstance(text, str):
                raise ValueError(
                    "Local Parakeet service returned an invalid transcript"
                )
            if text:
                print(text)
            if args.timings:
                print(
                    f"parakeet inference_ms={response.get('inferenceMs')}",
                    file=sys.stderr,
                )
    except Exception as error:
        if isinstance(error, (ValueError, FileNotFoundError, TimeoutError)):
            print(str(error), file=sys.stderr)
        else:
            print(
                f"Local Parakeet failed ({type(error).__name__}); check the model/runtime and service.",
                file=sys.stderr,
            )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
