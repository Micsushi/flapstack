"""Keep Windows benchmark descendants off the user's desktop."""
import ctypes as ct
from ctypes import wintypes as win
import msvcrt
import os
import subprocess
import sys
import uuid


class StartupInfo(ct.Structure):
    _fields_ = [
        ("cb", win.DWORD), ("lpReserved", win.LPWSTR), ("lpDesktop", win.LPWSTR),
        ("lpTitle", win.LPWSTR), ("dwX", win.DWORD), ("dwY", win.DWORD),
        ("dwXSize", win.DWORD), ("dwYSize", win.DWORD), ("dwXCountChars", win.DWORD),
        ("dwYCountChars", win.DWORD), ("dwFillAttribute", win.DWORD), ("dwFlags", win.DWORD),
        ("wShowWindow", win.WORD), ("cbReserved2", win.WORD), ("lpReserved2", win.LPVOID),
        ("hStdInput", win.HANDLE), ("hStdOutput", win.HANDLE), ("hStdError", win.HANDLE),
    ]


class ProcessInfo(ct.Structure):
    _fields_ = [("process", win.HANDLE), ("thread", win.HANDLE),
                ("pid", win.DWORD), ("thread_id", win.DWORD)]


user = ct.WinDLL("user32", use_last_error=True)
kernel = ct.WinDLL("kernel32", use_last_error=True)
user.CreateDesktopW.argtypes = [win.LPCWSTR, win.LPCWSTR, win.LPVOID, win.DWORD, win.DWORD, win.LPVOID]
user.CreateDesktopW.restype = win.HANDLE
user.CloseDesktop.argtypes = [win.HANDLE]
user.GetThreadDesktop.argtypes = [win.DWORD]
user.GetThreadDesktop.restype = win.HANDLE
user.GetUserObjectInformationW.argtypes = [win.HANDLE, ct.c_int, win.LPVOID, win.DWORD, ct.POINTER(win.DWORD)]
kernel.CreateProcessW.argtypes = [
    win.LPCWSTR, win.LPWSTR, win.LPVOID, win.LPVOID, win.BOOL, win.DWORD,
    win.LPVOID, win.LPCWSTR, ct.POINTER(StartupInfo), ct.POINTER(ProcessInfo),
]
kernel.CloseHandle.argtypes = [win.HANDLE]
kernel.WaitForSingleObject.argtypes = [win.HANDLE, win.DWORD]
kernel.WaitForSingleObject.restype = win.DWORD
kernel.GetExitCodeProcess.argtypes = [win.HANDLE, ct.POINTER(win.DWORD)]


def desktop_name():
    handle = user.GetThreadDesktop(kernel.GetCurrentThreadId())
    name = ct.create_unicode_buffer(256)
    needed = win.DWORD()
    if not user.GetUserObjectInformationW(handle, 2, name, ct.sizeof(name), ct.byref(needed)):
        raise ct.WinError(ct.get_last_error())
    return name.value


def run_private(command):
    name = "FlapstackBench-" + uuid.uuid4().hex
    # DESKTOP_CREATEWINDOW is required by CreateDesktopW. No switch permission is needed.
    desktop = user.CreateDesktopW(name, None, None, 0, 0x0002 | 0x0001, None)
    if not desktop:
        raise ct.WinError(ct.get_last_error())
    info = ProcessInfo()
    try:
        with open(os.devnull, "rb") as stdin:
            streams = [stdin, sys.stdout, sys.stderr]
            handles = [msvcrt.get_osfhandle(stream.fileno()) for stream in streams]
            inherited = [os.get_handle_inheritable(h) for h in handles]
            start = StartupInfo(cb=ct.sizeof(StartupInfo), lpDesktop=name,
                                dwFlags=0x100 | 0x1, wShowWindow=0,
                                hStdInput=handles[0], hStdOutput=handles[1], hStdError=handles[2])
            args = ct.create_unicode_buffer(subprocess.list2cmdline(command))
            try:
                for handle in handles:
                    os.set_handle_inheritable(handle, True)
                if not kernel.CreateProcessW(command[0], args, None, None, True,
                                             subprocess.CREATE_NO_WINDOW, None, None,
                                             ct.byref(start), ct.byref(info)):
                    raise ct.WinError(ct.get_last_error())
            finally:
                for handle, enabled in zip(handles, inherited):
                    os.set_handle_inheritable(handle, enabled)
        if kernel.WaitForSingleObject(info.process, 0xFFFFFFFF) != 0:
            raise ct.WinError(ct.get_last_error())
        result = win.DWORD()
        if not kernel.GetExitCodeProcess(info.process, ct.byref(result)):
            raise ct.WinError(ct.get_last_error())
        return result.value
    finally:
        if info.thread:
            kernel.CloseHandle(info.thread)
        if info.process:
            kernel.CloseHandle(info.process)
        user.CloseDesktop(desktop)
