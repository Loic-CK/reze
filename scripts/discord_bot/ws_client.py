"""Zero-dependency RFC 6455 TLS/TCP WebSocket client using Python stdlib only."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import ssl
import struct
import threading
import urllib.parse

_WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
_LOCALHOST_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
MAX_FRAME_BYTES = 4 * 1024 * 1024

OPCODE_CONTINUATION = 0x0
OPCODE_TEXT = 0x1
OPCODE_BINARY = 0x2
OPCODE_CLOSE = 0x8
OPCODE_PING = 0x9
OPCODE_PONG = 0xA


class WebSocketError(OSError):
    """Raised on RFC 6455 handshake, framing, or socket errors."""


class WebSocketClosed(WebSocketError):
    """Raised when the remote peer sends an RFC 6455 Close frame or EOF."""

    def __init__(self, code: int = 1006, reason: str = ""):
        self.code = int(code)
        self.reason = str(reason or "")
        super().__init__(f"WebSocket closed ({self.code}): {self.reason or 'no reason'}")


class StdlibWebSocket:
    """Minimal RFC 6455 client supporting WSS, masking, fragmentation, and Ping/Pong."""

    def __init__(self, allow_insecure_localhost: bool = True):
        self._allow_insecure_localhost = bool(allow_insecure_localhost)
        self._sock = None
        self._buf = bytearray()
        self._send_lock = threading.Lock()
        self._closed = False

    def connect(self, url: str, timeout: float = 15.0, headers: dict | None = None) -> None:
        parsed = urllib.parse.urlsplit(url)
        scheme = (parsed.scheme or "").lower()
        host = parsed.hostname or ""
        if not host:
            raise WebSocketError(f"Invalid WebSocket URL (missing host): {url!r}")
        if scheme == "wss":
            port = parsed.port or 443
            use_tls = True
        elif scheme == "ws" and self._allow_insecure_localhost and host.lower() in _LOCALHOST_HOSTS:
            port = parsed.port or 80
            use_tls = False
        else:
            raise WebSocketError(f"Refusing non-WSS WebSocket URL: {url!r}")

        target = parsed.path or "/"
        if parsed.query:
            target = f"{target}?{parsed.query}"

        raw_sock = socket.create_connection((host, port), timeout=timeout)
        sock = raw_sock
        if use_tls:
            ctx = ssl.create_default_context()
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            sock = ctx.wrap_socket(raw_sock, server_hostname=host)
            sock.settimeout(timeout)

        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        host_header = f"{host}:{port}" if parsed.port else host
        req_lines = [
            f"GET {target} HTTP/1.1",
            f"Host: {host_header}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {ws_key}",
            "Sec-WebSocket-Version: 13",
        ]
        for k, v in (headers or {}).items():
            req_lines.append(f"{k}: {v}")
        req_lines.extend(["", ""])

        try:
            sock.sendall("\r\n".join(req_lines).encode("ascii"))
            raw_buf = bytearray()
            while b"\r\n\r\n" not in raw_buf:
                chunk = sock.recv(4096)
                if not chunk:
                    raise WebSocketError("EOF during WebSocket HTTP upgrade handshake")
                raw_buf.extend(chunk)
                if len(raw_buf) > 32768:
                    raise WebSocketError("HTTP upgrade response headers too large")

            header_end = raw_buf.index(b"\r\n\r\n")
            header_bytes = bytes(raw_buf[:header_end])
            leftover = bytes(raw_buf[header_end + 4 :])
            self._parse_handshake_response(header_bytes, ws_key)
        except Exception:
            try:
                sock.close()
            except OSError:
                pass
            raise

        self._sock = sock
        self._buf = bytearray(leftover)
        self._closed = False

    def _parse_handshake_response(self, header_bytes: bytes, ws_key: str) -> None:
        lines = header_bytes.decode("latin-1").split("\r\n")
        if not lines or " 101 " not in lines[0]:
            status = lines[0] if lines else "<empty>"
            raise WebSocketError(f"Expected HTTP 101 Switching Protocols, got {status!r}")
        hdrs = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                hdrs[k.strip().lower()] = v.strip()
        expected_accept = base64.b64encode(
            hashlib.sha1((ws_key + _WS_MAGIC_GUID).encode("ascii")).digest()
        ).decode("ascii")
        actual_accept = hdrs.get("sec-websocket-accept", "")
        if actual_accept != expected_accept:
            raise WebSocketError("Invalid Sec-WebSocket-Accept digest from server")

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buf) < n:
            if self._sock is None:
                raise WebSocketClosed(1006, "socket closed")
            chunk = self._sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise WebSocketClosed(1006, "EOF from peer")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        if self._closed or self._sock is None:
            raise WebSocketClosed(1006, "cannot send on closed socket")
        header = bytearray()
        header.append(0x80 | (opcode & 0x0F))
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(payload[i] ^ mask[i & 3] for i in range(length))
        with self._send_lock:
            if self._closed or self._sock is None:
                raise WebSocketClosed(1006, "cannot send on closed socket")
            self._sock.sendall(bytes(header) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(OPCODE_TEXT, text.encode("utf-8"))

    def send_json(self, obj) -> None:
        self.send_text(json.dumps(obj, separators=(",", ":")))

    def send_pong(self, payload: bytes = b"") -> None:
        self._send_frame(OPCODE_PONG, payload[:125])

    def send_close(self, code: int = 1000, reason: str = "") -> None:
        body = struct.pack("!H", code) + reason.encode("utf-8")[:123]
        try:
            self._send_frame(OPCODE_CLOSE, body)
        except OSError:
            pass
        self.close()

    def _read_frame(self) -> tuple[bool, int, bytes]:
        b1, b2 = self._recv_exact(2)
        fin = bool(b1 & 0x80)
        opcode = b1 & 0x0F
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F
        if length == 126:
            (length,) = struct.unpack("!H", self._recv_exact(2))
        elif length == 127:
            (length,) = struct.unpack("!Q", self._recv_exact(8))
        if length > MAX_FRAME_BYTES:
            raise WebSocketError(f"Frame exceeds MAX_FRAME_BYTES ({length})")
        mask_key = self._recv_exact(4) if masked else b""
        payload = self._recv_exact(length) if length else b""
        if masked:
            payload = bytes(payload[i] ^ mask_key[i & 3] for i in range(length))
        return fin, opcode, payload

    def recv_text(self, timeout: float | None = None) -> str | None:
        if self._sock is None:
            raise WebSocketClosed(1006, "socket closed")
        prev_timeout = self._sock.gettimeout()
        if timeout is not None:
            self._sock.settimeout(timeout)
        try:
            fragments = []
            collecting = False
            while True:
                try:
                    fin, opcode, payload = self._read_frame()
                except socket.timeout:
                    if not collecting:
                        return None
                    raise WebSocketError("Timed out waiting for WebSocket continuation frame")

                if opcode == OPCODE_PING:
                    self.send_pong(payload)
                    continue
                if opcode == OPCODE_PONG:
                    continue
                if opcode == OPCODE_CLOSE:
                    code = 1005
                    reason = ""
                    if len(payload) >= 2:
                        (code,) = struct.unpack("!H", payload[:2])
                        reason = payload[2:].decode("utf-8", errors="replace")
                    self._closed = True
                    raise WebSocketClosed(code, reason)
                if opcode == OPCODE_TEXT:
                    if collecting:
                        raise WebSocketError("Unexpected new TEXT frame mid-fragmentation")
                    fragments = [payload]
                    if fin:
                        return payload.decode("utf-8")
                    collecting = True
                elif opcode == OPCODE_CONTINUATION:
                    if not collecting:
                        raise WebSocketError("Unexpected CONTINUATION frame")
                    fragments.append(payload)
                    if sum(len(f) for f in fragments) > MAX_FRAME_BYTES:
                        raise WebSocketError("Fragmented message exceeds MAX_FRAME_BYTES")
                    if fin:
                        return b"".join(fragments).decode("utf-8")
                elif opcode == OPCODE_BINARY:
                    if fin and not collecting:
                        return payload.decode("utf-8", errors="replace")
                    raise WebSocketError("Unsupported fragmented binary frame")
                else:
                    raise WebSocketError(f"Unknown WebSocket opcode: {opcode}")
        finally:
            if self._sock is not None and timeout is not None:
                try:
                    self._sock.settimeout(prev_timeout)
                except OSError:
                    pass

    def close(self) -> None:
        self._closed = True
        sock = self._sock
        self._sock = None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
