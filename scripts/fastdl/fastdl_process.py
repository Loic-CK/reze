import logging
import logging.handlers
import os
import signal
import sys
import threading


_LOG = logging.getLogger("reze-fastdl")
_LOG_OPEN_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
_STDIO_LOG_PATH: str | None = None
_REOPEN_GEN = 0


def _reopen_stdio_fds(log_path: str | None) -> bool:
    """Reopen fds 1 and 2 onto log_path using async-signal-safe syscalls."""
    if not log_path:
        return False
    try:
        log_fd = os.open(log_path, _LOG_OPEN_FLAGS, 0o600)
    except OSError:
        return False
    try:
        os.dup2(log_fd, 1)
        os.dup2(log_fd, 2)
    finally:
        if log_fd > 2:
            os.close(log_fd)
    return True


def reopen_stdio_log(log_file: str | None = None) -> bool:
    """Flush stdio buffers and reopen fds 1/2 onto the configured log path."""
    target = os.path.abspath(log_file) if log_file else _STDIO_LOG_PATH
    if not target:
        return False
    for stream in (sys.stdout, sys.stderr):
        if stream is None:
            continue
        try:
            stream.flush()
        except (OSError, ValueError):
            pass
    return _reopen_stdio_fds(target)


def _handle_sighup(_signum, _frame) -> None:
    """Signal external log rotation: reopen stdio fds and bump handler gen."""
    global _REOPEN_GEN
    _REOPEN_GEN += 1
    _reopen_stdio_fds(_STDIO_LOG_PATH)


def _install_sighup_handler() -> None:
    if threading.current_thread() is threading.main_thread() and hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, _handle_sighup)


class _SecureRotatingFileHandler(logging.handlers.RotatingFileHandler):
    """RotatingFileHandler that (re)creates the log file with 0600 perms,
    reopens daemon stdio fds after rotation, and reopens on SIGHUP."""

    def __init__(self, *args, **kwargs):
        self._reopen_gen = _REOPEN_GEN
        super().__init__(*args, **kwargs)

    def _open(self):
        fd = os.open(self.baseFilename, _LOG_OPEN_FLAGS, 0o600)
        return os.fdopen(fd, "a", encoding="utf-8")

    def emit(self, record):
        if self._reopen_gen != _REOPEN_GEN:
            self.acquire()
            try:
                if self._reopen_gen != _REOPEN_GEN:
                    if self.stream:
                        try:
                            self.stream.close()
                        except OSError:
                            pass
                        self.stream = None
                    self.stream = self._open()
                    self._reopen_gen = _REOPEN_GEN
            finally:
                self.release()
        super().emit(record)

    def doRollover(self):
        super().doRollover()
        if _STDIO_LOG_PATH and os.path.abspath(self.baseFilename) == _STDIO_LOG_PATH:
            reopen_stdio_log(self.baseFilename)


def configure_logging(log_file: str) -> None:
    """Route access logs to a rotating, owner-only (0600) log file.

    Used whenever --log-file is set, in daemon AND foreground mode.
    """
    if not log_file:
        return
    log_path = os.path.abspath(log_file)
    log_dir = os.path.dirname(log_path)
    if log_dir:
        os.makedirs(log_dir, exist_ok=True)
    handler = _SecureRotatingFileHandler(
        log_path, maxBytes=5 * 1024 * 1024, backupCount=3)
    try:
        os.chmod(log_path, 0o600)
    except OSError:
        pass
    handler.setFormatter(logging.Formatter("%(message)s"))
    _LOG.addHandler(handler)
    _LOG.setLevel(logging.INFO)
    _LOG.propagate = False


def _write_pid_file(pid_file: str, pid: int) -> None:
    """Write the PID file with owner-only (0600) permissions."""
    pid_dir = os.path.dirname(os.path.abspath(pid_file))
    if pid_dir:
        os.makedirs(pid_dir, exist_ok=True)
    fd = os.open(pid_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as pf:
        pf.write(f"{pid}\n")
    try:
        os.chmod(pid_file, 0o600)
    except OSError:
        pass


def daemonize(pid_file: str, log_file: str):
    """Fork into the background and detach the child from the invoking process.

    The parent writes its child PID when requested and exits without returning.
    The child returns after redirecting standard streams to the log or null.
    """
    global _STDIO_LOG_PATH
    pid = os.fork()
    if pid > 0:
        if pid_file:
            _write_pid_file(pid_file, pid)
        os._exit(0)

    os.setsid()
    os.umask(0o077)

    devnull_fd = os.open(os.devnull, os.O_RDONLY)
    os.dup2(devnull_fd, 0)
    if devnull_fd > 2:
        os.close(devnull_fd)

    if log_file:
        log_path = os.path.abspath(log_file)
        os.makedirs(os.path.dirname(log_path), exist_ok=True)
        # Owner-only (0600) log file; access logs go through the rotating
        # handler (configure_logging), this fd only catches stray prints
        # and tracebacks. Track it so rotation and SIGHUP reopen fds 1/2.
        log_fd = os.open(log_path, _LOG_OPEN_FLAGS, 0o600)
        _STDIO_LOG_PATH = log_path
        _install_sighup_handler()
    else:
        _STDIO_LOG_PATH = None
        log_fd = os.open(os.devnull, os.O_WRONLY)

    os.dup2(log_fd, 1)
    os.dup2(log_fd, 2)
    if log_fd > 2:
        os.close(log_fd)
