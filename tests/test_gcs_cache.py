"""Exercise cache HTTP requests and archive handling without cloud credentials."""

from contextlib import redirect_stderr, redirect_stdout
import http.server
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch

from scripts.ci import gcs_cache

TOKEN = "mock-sensitive-value"
BUCKET = "project_cloudbuild"
OBJECT = "reze-cache/test.tar.gz"
API = f"/storage/v1/b/{BUCKET}/o"
ENCODED = "reze-cache%2Ftest.tar.gz"


class Pipe:
    def makefile(self, mode, buffering=-1):
        return os.fdopen(os.dup(self.reader), mode, buffering)

    def sendall(self, data):
        while data:
            data = data[os.write(self.writer, data):]

    def close(self):
        os.close(self.reader)
        os.close(self.writer)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body=b""):
        self.send_response(status)
        if status == 302:
            self.send_header("Location", "/redirect")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass  # The client may reject Content-Length before reading the body.

    def do_GET(self):
        self.server.requests.append(self.path)
        if self.path == "/token" and self.headers.get("Metadata-Flavor") == "Google":
            self.reply(200, json.dumps({"access_token": TOKEN}).encode())
        elif (self.path == f"{API}/{ENCODED}?alt=media"
              and self.headers.get("Authorization") == f"Bearer {TOKEN}"):
            self.reply(self.server.status, self.server.data)
        else:
            self.reply(400)

    def do_POST(self):
        self.server.requests.append(self.path)
        if (self.path != f"/upload{API}?uploadType=media&name={ENCODED}"
                or self.headers.get("Authorization") != f"Bearer {TOKEN}"
                or self.headers.get("Content-Type") != "application/gzip"):
            self.reply(400)
            return
        self.server.data = self.rfile.read(int(self.headers["Content-Length"]))
        self.reply(200)


class CacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cache = self.root / "cache"
        try:
            server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
            port = server.server_port
        except PermissionError:
            # Restricted local runners may forbid socket binds. Run the same HTTP exchange over pipes.
            server = SimpleNamespace()
            port = 8080

            def connect(connection):
                if connection.port != port:
                    raise ConnectionRefusedError
                client, peer = Pipe(), Pipe()
                client.reader, peer.writer = os.pipe()
                peer.reader, client.writer = os.pipe()
                connection.sock = client
                worker = threading.Thread(target=serve, args=(peer,))
                worker.start()
                self.addCleanup(worker.join)

            def serve(peer):
                try:
                    Handler(peer, ("127.0.0.1", port), server)
                finally:
                    peer.close()

            replacement = patch("http.client.HTTPConnection.connect", connect)
            replacement.start()
            self.addCleanup(replacement.stop)
        self.server = server
        server.requests = []
        server.data = b""
        server.status = 200
        if isinstance(server, http.server.HTTPServer):
            thread = threading.Thread(target=server.serve_forever, args=(0.01,))
            thread.start()
            self.addCleanup(server.server_close)
            self.addCleanup(thread.join)
            self.addCleanup(server.shutdown)
        self.base = f"http://127.0.0.1:{port}"

    def invoke(self, action, bucket=BUCKET, name=OBJECT, metadata=None):
        env = {"REZE_GCS_METADATA_URL": metadata or self.base + "/token",
               "REZE_GCS_API_BASE": self.base + "/"}
        argv = ["gcs_cache.py", action, "--bucket", bucket, "--object", name, "--dir", str(self.cache)]
        output = io.StringIO()
        with patch.dict(os.environ, env), patch.object(sys, "argv", argv):
            with redirect_stdout(output), redirect_stderr(output):
                self.assertIsNone(gcs_cache.main())
        log = output.getvalue()
        self.assertNotIn(TOKEN, log)
        self.assertEqual(len(log.splitlines()), 1)
        self.assertTrue(log.startswith("[gcs-cache] "))
        return log

    def test_round_trip(self):
        (self.cache / "nested/empty").mkdir(parents=True)
        (self.cache / "nested/file").write_bytes(b"binary\x00data")
        (self.cache / "nested/file").chmod(0o700)
        (self.cache / "link").symlink_to("nested/file")
        os.mkfifo(self.cache / "fifo")
        self.assertIn("save complete", self.invoke("save"))
        self.cache = self.root / "other/restored"
        self.assertIn("restore complete", self.invoke("restore"))
        self.assertEqual((self.cache / "nested/file").read_bytes(), b"binary\x00data")
        self.assertTrue((self.cache / "nested/file").stat().st_mode & 0o100)
        self.assertTrue((self.cache / "nested/empty").is_dir())
        self.assertEqual(list(self.cache.iterdir()), [self.cache / "nested"])

    def test_missing_and_empty(self):
        self.assertIn("skip save (empty dir)", self.invoke("save"))
        self.cache.mkdir()
        self.assertIn("skip save (empty dir)", self.invoke("save"))
        self.assertFalse(self.server.requests)

    def test_http_errors_and_redirect(self):
        self.server.data = TOKEN.encode()
        for status in (404, 403, 503, 302):
            self.server.status = status
            self.assertIn(f"HTTP {status}", self.invoke("restore"))
        self.assertNotIn("/redirect", self.server.requests)

    def test_unreachable_metadata(self):
        self.assertIn("skip restore", self.invoke("restore", metadata="http://127.0.0.1:0/token"))
        self.assertFalse(self.server.requests)

    def test_invalid_args(self):
        for bucket, name in [("bad/bucket", OBJECT), (BUCKET, "/abs"), (BUCKET, "a/../b"),
                             ("Bad", OBJECT), (BUCKET, "query?x")]:
            self.assertIn("invalid arguments", self.invoke("restore", bucket, name))
        self.cache.symlink_to(self.root)
        self.assertIn("invalid arguments", self.invoke("save"))
        self.assertFalse(self.server.requests)

    def archive(self, name, kind=tarfile.REGTYPE):
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as archive:
            archive.addfile(tarfile.TarInfo("first"))
            member = tarfile.TarInfo(name)
            member.type = kind
            if member.islnk() or member.issym():
                member.linkname = "../escape"
            archive.addfile(member)
        self.server.data = data.getvalue()

    def test_unsafe_members_reject_entire_archive(self):
        for name, kind in [("../escape", tarfile.REGTYPE), ("/etc/passwd", tarfile.REGTYPE),
                           (str(self.root / "escape"), tarfile.REGTYPE), ("link", tarfile.SYMTYPE),
                           ("hard", tarfile.LNKTYPE), ("fifo", tarfile.FIFOTYPE), ("dev", tarfile.CHRTYPE)]:
            with self.subTest(name=name):
                self.archive(name, kind)
                self.assertIn("unsafe archive", self.invoke("restore"))
                self.assertFalse((self.root / "escape").exists())
                self.assertFalse(list(self.cache.iterdir()))

    def test_existing_destination_symlink(self):
        self.cache.mkdir()
        (self.cache / "sub").symlink_to(self.root)
        self.archive("sub/escape")
        self.assertIn("unsafe destination", self.invoke("restore"))
        self.assertFalse((self.root / "escape").exists())
        self.assertFalse((self.cache / "first").exists())

    def test_corrupt_archive(self):
        self.archive("second")
        self.server.data = self.server.data[:-5]
        self.assertIn("skip restore", self.invoke("restore"))
        self.assertFalse(list(self.cache.iterdir()))

    def test_concatenated_archive_rejected(self):
        self.archive("safe")
        first = self.server.data
        self.archive("../escape")
        self.server.data = first + self.server.data
        self.assertIn("skip restore", self.invoke("restore"))
        self.assertFalse(list(self.cache.iterdir()))

    def test_size_limits(self):
        self.archive("second")
        for limit in (32, 1024):
            with patch.object(gcs_cache, "MAX_BYTES", limit):
                self.assertIn("size limit", self.invoke("restore"))
                self.assertFalse(list(self.cache.iterdir()))
        self.server.requests.clear()
        (self.cache / "large").write_bytes(os.urandom(2048))
        with patch.object(gcs_cache, "MAX_BYTES", 1024):
            self.assertIn("size limit", self.invoke("save"))
        self.assertFalse(self.server.requests)
