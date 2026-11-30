#!/usr/bin/env python3
"""Build dist/DSHProxy-Windows.zip from working-tree bytes, never from local state.

No network, dependencies, checkout, npm install, or executable discovery. Windows
users extract the kit and run Build-Windows.cmd; only CI explicitly supplies a PE.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_ICON = '8edf565731e7fe24d8d489807c8f4df9f115713fe46d2fe0d7beb259b6ebedff'
MANIFEST = ROOT/'scripts/kit-manifest.json'
REGULAR = ('100644', '100755')
# The Windows C# sources stay a named list beside app/build.ps1's: the compiler
# fails on a missing file, and test/structure-desktop.test.js checks that every
# app/*.cs is named in both. Everything else comes from scripts/kit-manifest.json.
CSHARP = '''app/DSHProxyApp.cs app/AcpGuardian.cs app/Cli.cs app/SignInDialog.cs app/MainForm.cs
app/MainForm.Layout.cs app/MainForm.Gateway.cs app/MainForm.Status.cs app/MainForm.Accounts.cs
app/MainForm.Models.cs app/MainForm.Pickers.cs app/MainForm.Video.cs app/MainForm.VideoKeys.cs
app/MainForm.Krea.cs app/MainForm.Restart.cs app/MainForm.Setup.cs app/VideoSettings.cs
app/HarnessSetup.cs app/Krea.cs app/GatewayStatus.cs app/IdleStop.cs app/Dialogs.cs app/Skin.cs
app/WindowsLaneEditor.cs app/WindowsApiCatalog.cs app/DisplayContract.cs'''.split()


def glob(pattern):
    # `*` stays inside one folder; `**` spans any number of folders (also none).
    out, i = '', 0
    while i < len(pattern):
        if pattern.startswith('**/', i):
            out, i = out + '(?:.*/)?', i + 3
        elif pattern.startswith('**', i):
            out, i = out + '.*', i + 2
        elif pattern[i] == '*':
            out, i = out + '[^/]*', i + 1
        else:
            out, i = out + re.escape(pattern[i]), i + 1
    return re.compile(out + r'\Z')


def matches(name, patterns):
    return any(glob(p).match(name) for p in patterns)


def index():
    """Git's index as {path: mode}; refuses unmerged entries."""
    rows = subprocess.check_output(['git', '-C', str(ROOT), 'ls-files', '--stage', '-z']).decode().split('\0')
    modes = {}
    for row in filter(None, rows):
        meta, name = row.split('\t', 1)
        mode, _, stage = meta.split()
        if stage != '0':
            raise ValueError(f'Unmerged or unsupported index entry: {name}')
        modes[name] = mode
    return modes


def kit(macos=False, modes=None):
    """The tracked paths scripts/kit-manifest.json selects, after its checks.

    The macOS rule is applied when macos is true; the C# list is not included."""
    manifest = json.loads(regular(MANIFEST))
    modes = index() if modes is None else modes
    names = {n for n in modes if matches(n, manifest['include']) and not matches(n, manifest['exclude'])}
    if macos:
        rule = manifest['macos']
        names = {n for n in names if not matches(n, rule['drop']) or matches(n, rule['keep'])}
    for name in sorted(names):
        if modes[name] not in REGULAR:
            raise ValueError(f'Unmerged or unsupported index entry: {name}')
        if name not in manifest['exact'] and os.path.splitext(name)[1] not in manifest['extensions']:
            raise ValueError(f'Refusing a kit file whose extension is not allowed: {name}')
    exact = {p for p in manifest['include'] if '*' not in p}
    if macos:
        exact = {n for n in exact if not matches(n, manifest['macos']['drop']) or matches(n, manifest['macos']['keep'])}
    missing = exact - names
    if missing:
        raise ValueError(f'Missing tracked release inputs: {sorted(missing)}')
    return names


def regular(path):
    # Reject symlinked parents (also junctions on Windows), not just leaf links.
    if path.absolute() != path.resolve(strict=True) or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f'Not a regular unlinked file: {path}')
    return path.read_bytes()


def build(ci_exe=None, ci_guardian=None):
    if bool(ci_exe) != bool(ci_guardian):
        raise ValueError('Supply both CI executables or neither')
    modes = index()
    names = kit(modes=modes) | set(CSHARP)
    missing = {n for n in (*CSHARP, 'scripts/Build-Windows.cmd', 'scripts/WINDOWS-QUICKSTART.txt') if modes.get(n) not in REGULAR}
    if missing:
        raise ValueError(f'Missing tracked release inputs: {sorted(missing)}')
    files = {name: regular(ROOT/name) for name in names}
    icon = files['app/icon/DSHProxy.ico']
    if hashlib.sha256(icon).hexdigest() != PUBLIC_ICON:
        raise ValueError('Refusing unrecognized app icon')
    files['Build-Windows.cmd'] = regular(ROOT/'scripts/Build-Windows.cmd').replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
    files['START-HERE.txt'] = regular(ROOT/'scripts/WINDOWS-QUICKSTART.txt').replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
    if ci_exe is not None:
        path = Path(ci_exe).absolute()
        if path.name.lower() != 'dshproxy.exe':
            raise ValueError('Expected explicit CI-built DSHProxy.exe')
        pe = regular(path)
        off = int.from_bytes(pe[60:64], 'little')
        if pe[:2] != b'MZ' or off < 64 or pe[off:off+4] != b'PE\0\0' or icon not in pe:
            raise ValueError('Expected CI-built Windows PE with the public app.ico resource')
        files['DSHProxy.exe'] = pe
        path = Path(ci_guardian).absolute()
        if path.name != 'DSHProxyAcpGuardian.exe':
            raise ValueError('Expected explicit CI-built DSHProxyAcpGuardian.exe')
        helper = regular(path)
        off = int.from_bytes(helper[60:64], 'little')
        if (helper[:2] != b'MZ' or off < 64 or helper[off:off+4] != b'PE\0\0' or
                helper[off+92:off+94] != b'\x03\0' or b'AcpGuardian\0' not in helper):
            raise ValueError('Expected CI-built Windows console ACP guardian')
        files[path.name] = helper
    out = ROOT/'dist'
    if out.resolve() != out:
        raise ValueError('Unsafe dist directory')
    out.mkdir(exist_ok=True)
    dest = out/'DSHProxy-Windows.zip'
    if dest.resolve() != dest or (dest.exists() and not dest.is_file()):
        raise ValueError('Unsafe archive destination')
    with tempfile.NamedTemporaryFile(dir=out, suffix='.zip', delete=False) as tmp:
        partial = Path(tmp.name)
    try:
        with zipfile.ZipFile(partial, 'w') as z:
            for name, data in sorted(files.items()):
                info = zipfile.ZipInfo('DSHProxy/'+name, (1980,1,1,0,0,0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        with zipfile.ZipFile(partial) as z:
            if z.testzip() is not None or z.namelist() != ['DSHProxy/'+name for name in sorted(files)]:
                raise ValueError('Archive verification failed')
            for name,data in files.items():
                if z.read('DSHProxy/'+name) != data:
                    raise ValueError(f'Archive payload changed: {name}')
        os.replace(partial, dest)
    finally:
        if partial.exists():
            partial.unlink()
    print(f'{dest}: {len(files)} regular files, {dest.stat().st_size} bytes, SHA256 {hashlib.sha256(dest.read_bytes()).hexdigest()}')

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ci-exe', help='Explicit trusted public CI build; never taken from PATH or discovered in the checkout')
    parser.add_argument('--ci-guardian', help='Explicit CI-built companion console executable')
    args = parser.parse_args()
    build(args.ci_exe, args.ci_guardian)
