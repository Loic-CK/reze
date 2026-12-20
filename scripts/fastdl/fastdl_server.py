import collections
import http.server
import ipaddress
import json
import os
import secrets
import socket
import socketserver
import threading
import time
import urllib.parse

from fastdl_config import _detect_lan_ip, _rpg_bridge_dir, _secure_dir
from fastdl_security import (
    _TokenBucket,
    normalize_peer_ip,
    read_json_file_nofollow,
    sweep_stale_bridge_files,
)


class BoundedThreadingMixIn(socketserver.ThreadingMixIn):
    """ThreadingMixIn with global and per-IP caps on concurrent connections.

    When a cap (max_connections or max_connections_per_ip) is reached, the new
    connection is answered with 503 and closed instead of spawning another
    thread. Slots are always released when the worker thread finishes.
    """

    daemon_threads = True

    def __init__(self, *args, **kwargs):
        self.max_connections = int(os.environ.get("FASTDL_MAX_CONNECTIONS", "32"))
        self.max_connections_per_ip = max(
            1,
            min(
                self.max_connections,
                int(os.environ.get("FASTDL_MAX_CONNECTIONS_PER_IP", "8")),
            ),
        )
        self._conn_slots = threading.BoundedSemaphore(self.max_connections)
        self._per_ip_lock = threading.Lock()
        self._per_ip_counts = {}  # normalized peer IP -> active connection count
        super().__init__(*args, **kwargs)

    def _peer_ip_key(self, client_address):
        raw_ip = client_address[0] if client_address else None
        peer = normalize_peer_ip(raw_ip)
        if peer is None:
            return None
        nets = getattr(self, "trusted_proxy_networks", ())
        if any(peer.version == net.version and peer in net for net in nets):
            return None
        return str(peer)

    def _release_ip_slot(self, ip_key: str) -> None:
        with self._per_ip_lock:
            n = self._per_ip_counts.get(ip_key, 0)
            if n == 1:
                self._per_ip_counts.pop(ip_key, None)
            elif n > 1:
                self._per_ip_counts[ip_key] = n - 1

    def process_request(self, request, client_address):
        if not self._conn_slots.acquire(blocking=False):
            self._reject_saturated(request)
            return
        ip_key = self._peer_ip_key(client_address)
        if ip_key is not None:
            with self._per_ip_lock:
                if self._per_ip_counts.get(ip_key, 0) >= self.max_connections_per_ip:
                    self._conn_slots.release()
                    self._reject_saturated(request)
                    return
                self._per_ip_counts[ip_key] = self._per_ip_counts.get(ip_key, 0) + 1
        try:
            super().process_request(request, client_address)
        except BaseException:
            if ip_key is not None:
                self._release_ip_slot(ip_key)
            self._conn_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            peer = normalize_peer_ip(client_address[0] if client_address else None)
            if peer is not None:
                self._release_ip_slot(str(peer))
            self._conn_slots.release()

    def _reject_saturated(self, request):
        body = b"503 server saturated\n"
        try:
            # Bound the reject write so a slow/stalling peer cannot block
            # the main accept thread on sendall().
            request.settimeout(2.0)
            request.sendall(
                b"HTTP/1.1 503 Service Unavailable\r\n"
                b"Content-Type: text/plain; charset=utf-8\r\n"
                + f"Content-Length: {len(body)}\r\n".encode("ascii")
                + b"Connection: close\r\n"
                b"Referrer-Policy: no-referrer\r\n"
                b"X-Content-Type-Options: nosniff\r\n"
                b"X-Frame-Options: DENY\r\n"
                b"\r\n" + body
            )
        except OSError:
            pass
        finally:
            self.shutdown_request(request)


class FastDLServer(BoundedThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True

    def __init__(
        self,
        server_address,
        handler_class,
        cstrike_dir: str,
        socket_timeout: float = 15.0,
        public_origin: str = "",
    ):
        self.cstrike_dir = os.path.realpath(cstrike_dir)
        self.socket_timeout = socket_timeout
        configured_origin = ""
        configured_allow_http_ip = False
        for cfg_name in ("rpg.json", "rpg.local.json"):
            config_path = os.path.join(
                self.cstrike_dir, "addons", "reze", "configs", cfg_name
            )
            try:
                config = read_json_file_nofollow(config_path, max_bytes=2 * 1024 * 1024)
                web_cfg = config.get("web", {})
                if isinstance(web_cfg, dict):
                    if "base_url" in web_cfg:
                        configured_origin = str(web_cfg.get("base_url", "") or "").strip()
                    if "allow_http_ip" in web_cfg:
                        configured_allow_http_ip = bool(web_cfg.get("allow_http_ip"))
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError) as exc:
                raise ValueError(f"Invalid FastDL RPG config at {config_path}: {exc}") from exc
        env_allow_http = os.environ.get("FASTDL_ALLOW_HTTP_RPG", "").strip().lower()
        if env_allow_http in ("1", "true", "yes"):
            self.allow_http_ip = True
        elif env_allow_http in ("0", "false", "no"):
            self.allow_http_ip = False
        else:
            self.allow_http_ip = configured_allow_http_ip
        self.public_origin = (
            str(public_origin or "").strip().rstrip("/")
            or configured_origin.rstrip("/")
        )
        trusted = os.environ.get(
            "FASTDL_TRUSTED_PROXIES",
            "127.0.0.0/8,::1/128",
        )
        try:
            self.trusted_proxy_networks = [
                ipaddress.ip_network(item.strip(), strict=False)
                for item in trusted.split(",")
                if item.strip()
            ]
        except ValueError as exc:
            raise ValueError("FASTDL_TRUSTED_PROXIES contains an invalid CIDR") from exc
        if self.public_origin:
            parsed = urllib.parse.urlparse(self.public_origin)
            allowed_schemes = ("https", "http") if self.allow_http_ip else ("https",)
            if (
                parsed.scheme.lower() not in allowed_schemes
                or not parsed.netloc
                or parsed.path not in ("", "/")
                or parsed.query
                or parsed.fragment
            ):
                raise ValueError(
                    "FastDL public origin must be an absolute HTTPS origin"
                )
        self.rpg_rpc_timeout = 2.5
        # Cap concurrent /api/rpg/action bridge round-trips (M11).
        self.action_semaphore = threading.BoundedSemaphore(16)
        # Per-client discovery cap plus a tighter per-session action budget.
        self.action_rate_per_min = float(
            os.environ.get("FASTDL_ACTION_RATE_PER_MIN", "120")
        )
        self.session_action_rate_per_min = float(
            os.environ.get("FASTDL_SESSION_ACTION_RATE_PER_MIN", "12")
        )
        # GET /api/rpg/state polling budget for normal UI refreshes.
        self.state_rate_per_min = float(
            os.environ.get("FASTDL_STATE_RATE_PER_MIN", "60")
        )
        self._rate_lock = threading.Lock()
        # LRU bucket table (client IP -> _TokenBucket): hard-capped so
        # high-cardinality keys cannot grow RAM or lock hold time without
        # bound. Oldest entries are evicted on overflow.
        self._rate_buckets = collections.OrderedDict()
        self._max_rate_buckets = 4096
        # Per-session cap on in-flight actions, tied to the 16 action slots:
        # one session can never occupy more than a quarter of the pool.
        self._session_lock = threading.Lock()
        self._session_inflight = {}  # session token -> in-flight count
        self._max_session_inflight = max(1, 16 // 4)
        self._last_web_base_url = None
        self._sweep_lock = threading.Lock()
        self._last_bridge_sweep = 0.0
        # A bind host containing ":" is an IPv6 literal (e.g. "::" or "::1"),
        # so the listening socket must be created with AF_INET6.
        bind_host = str(server_address[0] or "")
        if ":" in bind_host:
            self.address_family = socket.AF_INET6
        super().__init__(server_address, handler_class)
        self.refresh_web_base_url()
        self.maybe_sweep_stale_bridge_files(force=True)

    @staticmethod
    def _normalize_rate_key(key: str) -> str:
        """Collapse IPv6 client rate-limit keys to their /64 prefix.

        Without this, a single attacker holding a /64 could mint unbounded
        distinct keys and churn the LRU bucket table.
        """
        kind, separator, value = key.partition(":")
        if kind != "client" or not separator:
            return key
        try:
            addr = ipaddress.ip_address(value)
        except ValueError:
            return key
        if isinstance(addr, ipaddress.IPv6Address):
            network = ipaddress.ip_network(f"{addr}/64", strict=False)
            return f"{kind}:{network.network_address}"
        return key

    def _consume_rate_bucket(self, key: str, rate_per_min: float) -> bool:
        """Shared bounded-LRU token-bucket limiter; True when rate-limited."""
        key = self._normalize_rate_key(key)
        refill = rate_per_min / 60.0
        with self._rate_lock:
            bucket = self._rate_buckets.get(key)
            if bucket is None:
                bucket = _TokenBucket(rate_per_min, refill)
                self._rate_buckets[key] = bucket
            else:
                self._rate_buckets.move_to_end(key)
            while len(self._rate_buckets) > self._max_rate_buckets:
                self._rate_buckets.popitem(last=False)
            return not bucket.try_consume()

    def action_rate_limited(self, key: str, rate_per_min=None) -> bool:
        """True when a client or session has exhausted its POST action budget."""
        rate = (
            self.action_rate_per_min
            if rate_per_min is None
            else rate_per_min
        )
        return self._consume_rate_bucket(key, rate)

    def state_rate_limited(self, key: str, rate_per_min=None) -> bool:
        """True when a client or session has exhausted its state-poll budget."""
        rate = (
            self.state_rate_per_min
            if rate_per_min is None
            else rate_per_min
        )
        return self._consume_rate_bucket(key, rate)

    def session_inflight_acquire(self, token: str) -> bool:
        with self._session_lock:
            n = self._session_inflight.get(token, 0)
            if n >= self._max_session_inflight:
                return False
            self._session_inflight[token] = n + 1
            return True

    def session_inflight_release(self, token: str) -> None:
        with self._session_lock:
            n = self._session_inflight.get(token, 0)
            if n <= 1:
                self._session_inflight.pop(token, None)
            else:
                self._session_inflight[token] = n - 1

    def maybe_sweep_stale_bridge_files(self, force: bool = False, interval_sec: float = 30.0) -> int:
        """Sweep orphaned stale req_/res_ bridge files at startup or throttled intervals."""
        now = time.monotonic()
        with self._sweep_lock:
            if not force and (now - self._last_bridge_sweep) < interval_sec:
                return 0
            self._last_bridge_sweep = now
        return sweep_stale_bridge_files(_rpg_bridge_dir(self.cstrike_dir))

    def refresh_web_base_url(self) -> str:
        """Publish the configured RPG origin, or the loopback development origin."""
        host, port = self.server_address[0], int(self.server_address[1])
        if self.public_origin:
            url = self.public_origin
        else:
            if not host or host in ("0.0.0.0", "::"):
                host = _detect_lan_ip() if self.allow_http_ip else "127.0.0.1"
            elif ":" in host and not host.startswith("["):
                host = f"[{host}]"
            url = f"http://{host}:{port}"
        bridge_dir = _rpg_bridge_dir(self.cstrike_dir)
        target = os.path.join(bridge_dir, "web_base_url.txt")
        # Avoid churn/race on /healthz: skip the rewrite when the URL is
        # unchanged and the file is still on disk (L13).
        if self._last_web_base_url == url and os.path.isfile(target):
            return url
        tmp = f"{target}.{secrets.token_hex(4)}.tmp"
        try:
            os.makedirs(bridge_dir, exist_ok=True)
            _secure_dir(bridge_dir)
            _secure_dir(os.path.join(bridge_dir, "sessions"))
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(url + "\n")
            os.replace(tmp, target)
            self._last_web_base_url = url
        except OSError:
            pass
        return url
