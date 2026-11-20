"""Run a command with a timeout and CPU and memory limits, ending everything it started on timeout.

`subprocess.run(timeout=)` kills only the process it started. A child that outlives it (a test
runner's worker, `sleep 30 &` in a shell answer) keeps running elsewhere, and on Windows, where it
also holds the output pipes, the run waits for it. So `run` works like `subprocess.run` (text
output, `CompletedProcess`, `TimeoutExpired` with what was printed so far) but:

- POSIX: the limits are rlimits set in the child, and the child gets its own session, whose whole
  process group is killed on timeout. macOS doesn't enforce RLIMIT_AS; the CPU limit still applies.
- Windows: the child starts suspended inside a Job Object (so nothing escapes it), with a per-process
  memory and CPU-time limit and kill-on-close. On timeout the job is ended, and everything with it.
"""

import os
import signal
import subprocess
from collections.abc import Sequence

try:
    import resource
except ImportError:  # Windows
    resource = None

KILL_GRACE = 5.0  # seconds to collect the output once everything has been killed


def _rlimits(cpu_seconds: int | None, memory_bytes: int | None):
    rl = resource
    if rl is None or (cpu_seconds is None and memory_bytes is None):
        return None

    def apply() -> None:
        if cpu_seconds is not None:
            rl.setrlimit(rl.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
        if memory_bytes is not None:
            try:
                rl.setrlimit(rl.RLIMIT_AS, (memory_bytes, memory_bytes))
            except (ValueError, OSError):
                pass  # macOS doesn't support RLIMIT_AS

    return apply


def run(
    cmd: Sequence[str],
    *,
    timeout: float,
    cpu_seconds: int | None = None,
    memory_bytes: int | None = None,
    cwd: str | os.PathLike | None = None,
    env: dict[str, str] | None = None,
    input: str | None = None,
    errors: str = "replace",
) -> subprocess.CompletedProcess:
    """Like subprocess.run(cmd, capture_output=True, text=True, timeout=...), with limits, and a
    timeout that ends every process the command started."""
    kwargs: dict = dict(
        cwd=cwd,
        env=env,
        stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        encoding="utf-8",
        errors=errors,
    )
    job = None
    if os.name == "nt":
        kwargs["creationflags"] = _CREATE_SUSPENDED | _CREATE_NO_WINDOW
    else:
        kwargs["preexec_fn"] = _rlimits(cpu_seconds, memory_bytes)
        kwargs["start_new_session"] = True
    p = subprocess.Popen(list(cmd), **kwargs)
    try:
        if os.name == "nt":
            job = _Job.start(p, cpu_seconds, memory_bytes)
        try:
            out, err = p.communicate(input, timeout=timeout)
        except subprocess.TimeoutExpired:
            _kill_all(p, job)
            try:
                out, err = p.communicate(timeout=KILL_GRACE)
            except subprocess.TimeoutExpired:  # something escaped and holds the pipes: give up on it
                p.kill()
                out, err = "", ""
            raise subprocess.TimeoutExpired(list(cmd), timeout, output=out, stderr=err) from None
        return subprocess.CompletedProcess(list(cmd), p.returncode, out, err)
    finally:
        if p.poll() is None:
            _kill_all(p, job)
            p.wait()
        if job is not None:
            job.close()


def _kill_all(p: subprocess.Popen, job: "_Job | None") -> None:
    if job is not None:
        job.terminate()
    elif os.name != "nt":
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
    try:
        p.kill()
    except OSError:
        pass


# ---------------------------------------------------------------- Windows Job Objects (ctypes, no dependency)

_CREATE_SUSPENDED = 0x00000004
_CREATE_NO_WINDOW = 0x08000000


class _Job:
    """A Windows Job Object holding a process and everything it starts."""

    def __init__(self, handle: int) -> None:
        self.handle = handle

    @classmethod
    def start(cls, p: subprocess.Popen, cpu_seconds: int | None, memory_bytes: int | None) -> "_Job | None":
        """Put the suspended process `p` in a new job with the limits, then let it run.

        It was started suspended so that nothing it starts can slip out before it's in the job. If
        the job can't be made (very old Windows), it runs anyway, bounded by the timeout alone."""
        import ctypes
        from ctypes import wintypes

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        ntdll = ctypes.WinDLL("ntdll")
        k32.CreateJobObjectW.restype = wintypes.HANDLE
        k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        k32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        k32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]

        handle = int(p._handle)  # type: ignore[attr-defined]  # Popen's process handle on Windows
        job = k32.CreateJobObjectW(None, None)
        if job:
            info = _ExtendedLimits()
            flags = _KILL_ON_JOB_CLOSE | _DIE_ON_UNHANDLED_EXCEPTION
            if cpu_seconds is not None:
                flags |= _LIMIT_PROCESS_TIME
                info.BasicLimitInformation.PerProcessUserTimeLimit = cpu_seconds * 10_000_000  # 100ns ticks
            if memory_bytes is not None:
                flags |= _LIMIT_PROCESS_MEMORY
                info.ProcessMemoryLimit = memory_bytes
            info.BasicLimitInformation.LimitFlags = flags
            ok = k32.SetInformationJobObject(job, _EXTENDED_LIMIT_INFORMATION, ctypes.byref(info), ctypes.sizeof(info))
            if not (ok and k32.AssignProcessToJobObject(job, handle)):
                k32.CloseHandle(job)
                job = None
        ntdll.NtResumeProcess(handle)
        return cls(job) if job else None

    def terminate(self) -> None:
        import ctypes

        ctypes.WinDLL("kernel32").TerminateJobObject(self.handle, 1)

    def close(self) -> None:
        import ctypes

        ctypes.WinDLL("kernel32").CloseHandle(self.handle)  # kill-on-close: anything left ends here


_LIMIT_PROCESS_TIME = 0x00000002
_LIMIT_PROCESS_MEMORY = 0x00000100
_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400  # no "stopped working" dialog
_KILL_ON_JOB_CLOSE = 0x00002000
_EXTENDED_LIMIT_INFORMATION = 9

if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    class _BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_longlong),
            ("PerJobUserTimeLimit", ctypes.c_longlong),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class _IoCounters(ctypes.Structure):
        _fields_ = [
            (name, ctypes.c_ulonglong) for name in ("Read", "Write", "Other", "ReadBytes", "WriteBytes", "OtherBytes")
        ]

    class _ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", _BasicLimits),
            ("IoInfo", _IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]
