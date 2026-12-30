import math
import os
import signal
import subprocess
import sys
from threading import Thread
from time import sleep


def windows_job(memory, cpu_percent, parent_pid):
    import ctypes
    from ctypes import wintypes

    class BasicLimit(ctypes.Structure):
        _fields_ = [
            ("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
            ("flags", wintypes.DWORD), ("min_working_set", ctypes.c_size_t),
            ("max_working_set", ctypes.c_size_t), ("active_processes", wintypes.DWORD),
            ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD), ("scheduling", wintypes.DWORD),
        ]

    class ExtendedLimit(ctypes.Structure):
        _fields_ = [
            ("basic", BasicLimit), ("io", ctypes.c_uint64 * 6),
            ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
            ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t),
        ]

    class CpuLimit(ctypes.Structure):
        _fields_ = [("flags", wintypes.DWORD), ("rate", wintypes.DWORD)]

    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
    api.CreateJobObjectW.restype = wintypes.HANDLE
    api.GetCurrentProcess.restype = wintypes.HANDLE
    api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    api.OpenProcess.restype = wintypes.HANDLE
    api.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    api.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
    api.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    handle = api.CreateJobObjectW(None, None)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())

    extended = ExtendedLimit()
    extended.basic.flags = 0x200 | 0x2000  # JOB_MEMORY and KILL_ON_JOB_CLOSE
    extended.job_memory = memory
    cpu = CpuLimit(0x1 | 0x4, cpu_percent * 100)  # ENABLE and HARD_CAP
    for info_class, info in ((9, extended), (15, cpu)):
        if not api.SetInformationJobObject(handle, info_class, ctypes.byref(info), ctypes.sizeof(info)):
            raise ctypes.WinError(ctypes.get_last_error())
    # Descendants inherit the job. The handle stays open in this launcher until it exits.
    if not api.AssignProcessToJobObject(handle, api.GetCurrentProcess()):
        raise ctypes.WinError(ctypes.get_last_error())
    parent = api.OpenProcess(0x100000, False, parent_pid)  # SYNCHRONIZE
    if not parent:
        raise ctypes.WinError(ctypes.get_last_error())

    def stop_after_parent():
        api.WaitForSingleObject(parent, 0xFFFFFFFF)
        os._exit(1)

    Thread(target=stop_after_parent, daemon=True).start()


def unix_limits(memory, cpu_percent, parent_pid):
    import resource

    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    memory = min(value for value in (memory, soft, hard) if value != resource.RLIM_INFINITY)
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    if hasattr(os, "sched_getaffinity"):
        cpus = sorted(os.sched_getaffinity(0))
        count = max(1, math.floor(len(cpus) * cpu_percent / 100))
        os.sched_setaffinity(0, cpus[:count])

    def stop_after_parent():
        while os.getppid() == parent_pid:
            sleep(0.5)
        os.killpg(os.getpgrp(), signal.SIGKILL)

    if os.getpgrp() != os.getpid():
        raise OSError('Cần một nhóm tiến trình riêng cho tác vụ media.')
    Thread(target=stop_after_parent, daemon=True).start()


if __name__ == "__main__":
    memory_mb, cpu, parent, *command = sys.argv[1:]
    memory = int(memory_mb) * 1024 * 1024
    cpu_percent = int(cpu)
    try:
        if os.name == "nt":
            windows_job(memory, cpu_percent, int(parent))
        else:
            unix_limits(memory, cpu_percent, int(parent))
        sys.exit(subprocess.call(command))
    except OSError as error:
        print(f"Không khởi chạy được tiến trình media có giới hạn: {error}", file=sys.stderr, flush=True)
        sys.exit(1)
