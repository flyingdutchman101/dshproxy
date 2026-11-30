#!/usr/bin/env python3
"""Build dist/DSHProxy-Windows.zip from working-tree bytes, never from local state.

No network, dependencies, checkout, npm install, or executable discovery. Windows
users extract the kit and run Build-Windows.cmd; only CI explicitly supplies a PE.
"""
import argparse
import fnmatch
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_ICON = '8edf565731e7fe24d8d489807c8f4df9f115713fe46d2fe0d7beb259b6ebedff'
MANIFEST = ROOT/'scripts/kit-manifest.json'
KIT_FILES = ROOT/'scripts/kit-files.txt'
REGULAR = ('100644', '100755')
# The Windows C# sources stay a named list beside app/build.ps1's: the compiler
# fails on a missing file, and test/structure-desktop.test.js checks that every
# app/*.cs is named in both. Everything else comes from scripts/kit-manifest.json.
CSHARP = '''app/DSHProxyApp.cs app/AcpGuardian.cs app/WinSecHelper.cs app/Cli.cs app/SignInDialog.cs app/MainForm.cs
app/MainForm.Layout.cs app/MainForm.Gateway.cs app/MainForm.Status.cs app/MainForm.Accounts.cs
app/MainForm.Models.cs app/MainForm.Pickers.cs app/MainForm.Video.cs app/MainForm.VideoKeys.cs
app/MainForm.Krea.cs app/MainForm.Restart.cs app/MainForm.Setup.cs app/MainForm.Experience.cs app/VideoSettings.cs
app/HarnessSetup.cs app/Krea.cs app/GatewayStatus.cs app/IdleStop.cs app/Dialogs.cs app/Skin.cs
app/WindowsLaneEditor.cs app/WindowsApiCatalog.cs app/DisplayContract.cs'''.split()
# Written into the Windows kit under another name, from these tracked files.
RENAMED = {'Build-Windows.cmd': 'scripts/Build-Windows.cmd', 'START-HERE.txt': 'scripts/WINDOWS-QUICKSTART.txt'}
# No test, fixture, secret, evidence file or script enters a kit, whatever the
# manifest says. Compared without regard to case; a match stops the build.
REFUSED_FOLDERS = {'test', 'tests', 'testing', '__tests__', '__mocks__', 'fixtures', 'snapshots',
                   'evidence', 'docs', 'node_modules', 'scripts'}  # and any folder or file starting with '.'
REFUSED_NAMES = ('*.spec.*', '*.test.*', '*fixture*', '*secret*', '*credential*', '*.env*', '*.pem', '*.key')
# Reviewed one by one: a shipped module whose name, not its content, matches a
# refused name. src/secrets.js stores and wraps the user's keys; it holds none.
REVIEWED_NAMES = {'src/secrets.js'}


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


def refused(name):
    parts = name.lower().split('/')
    if any(part.startswith('.') or part in REFUSED_FOLDERS for part in parts):
        return True
    return name not in REVIEWED_NAMES and any(fnmatch.fnmatchcase(parts[-1], p) for p in REFUSED_NAMES)


def index():
    """Git's index as {path: mode}; refuses unmerged entries."""
    try:
        rows = subprocess.check_output(['git', '-C', str(ROOT), 'ls-files', '--stage', '-z'], stderr=subprocess.PIPE).decode().split('\0')
    except subprocess.CalledProcessError as error:
        detail = error.stderr.decode('utf-8', 'replace').strip()
        raise ValueError(f'Not a Git checkout (git ls-files failed: {detail or error.returncode}). Package from a Git checkout.')
    modes = {}
    for row in filter(None, rows):
        meta, name = row.split('\t', 1)
        mode, _, stage = meta.split()
        if stage != '0':
            raise ValueError(f'Unmerged or unsupported index entry: {name}')
        modes[name] = mode
    return modes


def check_untracked_refused():
    """Stops a build when an untracked secret/test file sits under a shipped folder."""
    try:
        rows = subprocess.check_output(
            ['git', '-C', str(ROOT), 'ls-files', '--others', '-z', '--', 'bin', 'src', 'integrations/dsh-video', 'app'],
            stderr=subprocess.PIPE,
        ).decode().split('\0')
    except subprocess.CalledProcessError as error:
        detail = error.stderr.decode('utf-8', 'replace').strip()
        raise ValueError(f'git ls-files --others failed: {detail or error.returncode}')
    bad = sorted(n for n in filter(None, rows) if refused(n))
    if bad:
        raise ValueError(f'Refusing untracked files that must not sit in shipped folders (test, fixture, secret, evidence, script, hidden): {bad}')


def kit(macos=False, modes=None):
    """The tracked paths scripts/kit-manifest.json selects, after the refusals.

    The macOS rule is applied when macos is true; the C# list is not included."""
    manifest = json.loads(regular(MANIFEST))
    modes = index() if modes is None else modes
    unmatched = [p for p in manifest['include'] if not any(glob(p).match(n) for n in modes)]
    if unmatched:
        raise ValueError(f'Missing tracked release inputs: {unmatched}')
    names = {n for n in modes if matches(n, manifest['include'])}
    bad = sorted(n for n in names if refused(n))
    if bad:
        raise ValueError(f'Refusing files that must not enter a kit (test, fixture, secret, evidence, script, hidden): {bad}')
    for name in sorted(names):
        if modes[name] not in REGULAR:
            raise ValueError(f'Unmerged or unsupported index entry: {name}')
    if macos:
        rule = manifest['macos']
        names = {n for n in names if not matches(n, rule['drop']) or matches(n, rule['keep'])}
    return names


def windows(modes=None):
    """Every file the Windows kit carries, by its name in the kit (without the
    CI-built executables), mapped to the tracked file it is read from."""
    modes = index() if modes is None else modes
    sources = {n: n for n in kit(modes=modes) | set(CSHARP)}
    sources.update(RENAMED)
    missing = sorted(n for n in (*CSHARP, *RENAMED.values()) if modes.get(n) not in REGULAR)
    if missing:
        raise ValueError(f'Missing tracked release inputs: {missing}')
    return sources


def listed(section):
    """The [section] lines of scripts/kit-files.txt."""
    out, current = set(), None
    for line in regular(KIT_FILES).decode('utf-8').splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('[') and line.endswith(']'):
            current = line[1:-1]
        elif current == section:
            out.add(line)
    return out


def compare(section, names):
    """Stops when what the manifest resolves differs from scripts/kit-files.txt."""
    expected = listed(section)
    added, missing = sorted(set(names) - expected), sorted(expected - set(names))
    if added or missing:
        raise ValueError(f'The {section} kit differs from scripts/kit-files.txt: added {added}, missing {missing}. '
                         'If that is intended, run python3 scripts/package-windows.py --update-list and commit the diff.')


def update_list():
    modes = index()
    text = ['# Every file each kit carries, one per line, sorted. The packagers stop when what',
            '# scripts/kit-manifest.json resolves differs from this list. Rewrite it with',
            '# python3 scripts/package-windows.py --update-list, then review its diff.',
            '# [windows]: names inside DSHProxy-Windows.zip, without the executables CI adds.',
            '# [macos]: files copied into DSHProxy.app/Contents/Resources/runtime; package-macos.py',
            '# adds node_modules/yaml and a stub src/self-update/command.js.',
            '', '[windows]', *sorted(windows(modes)), '', '[macos]', *sorted(kit(macos=True, modes=modes))]
    with open(KIT_FILES, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(text) + '\n')


def regular(path):
    # Reject symlinked parents (also junctions on Windows), not just leaf links.
    try:
        resolved = path.resolve(strict=True)
    except FileNotFoundError:
        try:
            label = path.relative_to(ROOT).as_posix()
        except ValueError:
            label = str(path)
        raise ValueError(f'Missing file on disk: {label}')
    if path.absolute() != resolved or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f'Not a regular unlinked file: {path}')
    return path.read_bytes()


def build(ci_exe=None, ci_guardian=None, ci_winsec=None):
    if bool(ci_exe) != bool(ci_guardian):
        raise ValueError('Supply both CI executables or neither')
    if ci_winsec is not None and ci_exe is None:
        raise ValueError('Supply --ci-exe and --ci-guardian when supplying --ci-winsec')
    sources = windows()
    compare('windows', sources)
    check_untracked_refused()
    files = {name: regular(ROOT/source) for name, source in sources.items()}
    icon = files['app/icon/DSHProxy.ico']
    if hashlib.sha256(icon).hexdigest() != PUBLIC_ICON:
        raise ValueError('Refusing unrecognized app icon')
    for name in RENAMED:
        files[name] = files[name].replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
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
        if ci_winsec is not None:
            wpath = Path(ci_winsec).absolute()
            if wpath.name != 'DSHProxyWinSec.exe':
                raise ValueError('Expected explicit CI-built DSHProxyWinSec.exe')
            winsec = regular(wpath)
            off = int.from_bytes(winsec[60:64], 'little')
            if (winsec[:2] != b'MZ' or off < 64 or winsec[off:off+4] != b'PE\0\0' or
                    winsec[off+92:off+94] != b'\x03\0' or b'WinSecHelper\0' not in winsec):
                raise ValueError('Expected CI-built Windows console security helper')
            files[wpath.name] = winsec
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
    parser.add_argument('--ci-winsec', help='Optional explicit CI-built Windows DPAPI/ACL console helper')
    parser.add_argument('--list', action='store_true', help='Print the files the manifest resolves for the Windows kit; build nothing')
    parser.add_argument('--update-list', action='store_true', help='Rewrite scripts/kit-files.txt (both kits) from the manifest; build nothing')
    args = parser.parse_args()
    try:
        if args.list:
            sys.stdout.write(''.join(name + '\n' for name in sorted(windows())))
        elif args.update_list:
            update_list()
            print(f'Wrote {KIT_FILES.relative_to(ROOT).as_posix()}')
        else:
            build(args.ci_exe, args.ci_guardian, args.ci_winsec)
    except ValueError as error:
        sys.exit(f'package-windows.py: {error}')
