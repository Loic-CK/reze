import logging
import logging.handlers
import os


_LOG = logging.getLogger("reze-fastdl")


class _SecureRotatingFileHandler(logging.handlers.RotatingFileHandler):
    """RotatingFileHandler that (re)creates the log file with 0600 perms,
    including after every rotation."""

    def _open(self):
        fd = os.open(self.baseFilename, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        return os.fdopen(fd, "a", encoding="utf-8")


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
        os.makedirs(os.path.dirname(os.path.abspath(log_file)), exist_ok=True)
        # Owner-only (0600) log file; access logs go through the rotating
        # handler (configure_logging), this fd only catches stray prints
        # and tracebacks.
        log_fd = os.open(log_file, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    else:
        log_fd = os.open(os.devnull, os.O_WRONLY)

    os.dup2(log_fd, 1)
    os.dup2(log_fd, 2)
    if log_fd > 2:
        os.close(log_fd)
