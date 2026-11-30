#!/usr/bin/env python3
"""Build dist/DSHProxy-Windows.zip from working-tree bytes, never from local state.

No network, dependencies, checkout, npm install, or executable discovery. Windows
users extract the kit and run Build-Windows.cmd; only CI explicitly supplies a PE.
"""
import argparse
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = 'integrations/dsh-video/'
PUBLIC_ICON = '8edf565731e7fe24d8d489807c8f4df9f115713fe46d2fe0d7beb259b6ebedff'
# Exact paths only: a new tracked fixture, secret, evidence file or script cannot
# enter the kit merely because it lives in a runtime directory.
TRACKED = set('LICENSE package.json package-lock.json backend.lock.json bin/dshproxy.js bin/dshproxy-krea.js app/DSHProxyApp.cs app/AcpGuardian.cs app/WindowsLaneEditor.cs app/WindowsApiCatalog.cs app/DisplayContract.cs app/Cli.cs app/Dialogs.cs app/GatewayStatus.cs app/HarnessSetup.cs app/IdleStop.cs app/Krea.cs app/MainForm.Accounts.cs app/MainForm.Gateway.cs app/MainForm.Krea.cs app/MainForm.Layout.cs app/MainForm.Models.cs app/MainForm.Pickers.cs app/MainForm.Restart.cs app/MainForm.Setup.cs app/MainForm.Status.cs app/MainForm.Video.cs app/MainForm.VideoKeys.cs app/MainForm.cs app/SignInDialog.cs app/VideoSettings.cs app/Skin.cs app/build.ps1 app/icon/DSHProxy.ico app/icon/NOTICE.md app/logos/SOURCE.md src/voice/README.md'.split())
TRACKED.update('app/logos/'+name+'.png' for name in 'alibaba antigravity bytedance claude codex deepseek kimi krea minimax mistral moonshot openrouter qwen zai'.split())
TRACKED.update(PLUGIN+name for name in '''FOREPLAY.md README.md cordis.patch.yml icon.svg index.js locale/en.json package.json runner.cjs lib/antigravity-picker.js lib/antigravity-setup.js lib/bridge.js lib/config.js lib/foreplay-policy.js lib/foreplay.js lib/submit.js lib/tools.js'''.split())
for subdir, names in {
    '': 'accounts api-catalog app catalog cli control daemon default-lanes display filelock keywrap-darwin lanes limits login models platform presets primary providers secrets settings',
    'antigravity-cli/': 'client desktop process-tree provider setup-platform setup', 'backend/': 'config install management supervisor trial updater',
    'cli/': 'control-client start status', 'daemon/': 'drain offerings', 'dsh/': 'bundle profile', 'gateway/': 'content failover request server sessions', 'krea-helper/': 'mcp oauth',
    'provider-picker/': 'foreplay-child foreplay-tools index settings voice-child voice', 'research/': 'command',
    'self-update/': 'candidate command desktop-host desktop-worker install-worker install result',
    'video/': 'catalog command elevenlabs keys krea-preset settings transport workspace',
    'video/picker/': 'child classify cli entries flow http index ops paid-process settings store stream',
    'voice/': 'catalog command io picker transport websocket',
}.items():
    TRACKED.update('src/'+subdir+name+'.js' for name in names.split())
AUTO = {PLUGIN+'lib/auto-'+name for name in '''dispatch.js host.js native-authority.js native-connection.js native-turn.js native.js picker.js role.cjs routing.cjs work.cjs'''.split()}


def regular(path):
    # Reject symlinked parents (also junctions on Windows), not just leaf links.
    if path.absolute() != path.resolve(strict=True) or not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f'Not a regular unlinked file: {path}')
    return path.read_bytes()


def build(ci_exe=None, ci_guardian=None):
    if bool(ci_exe) != bool(ci_guardian):
        raise ValueError('Supply both CI executables or neither')
    index = subprocess.check_output(['git', '-C', str(ROOT), 'ls-files', '--stage', '-z']).decode().split('\0')
    regular_index = set()
    for row in filter(None, index):
        meta, name = row.split('\t', 1)
        mode, _, stage = meta.split()
        if stage != '0' or (name in TRACKED | AUTO and mode not in ('100644','100755')):
            raise ValueError(f'Unmerged or unsupported index entry: {name}')
        if mode in ('100644','100755'):
            regular_index.add(name)
    missing = (TRACKED | AUTO | {'scripts/Build-Windows.cmd', 'scripts/WINDOWS-QUICKSTART.txt'}) - regular_index
    if missing:
        raise ValueError(f'Missing tracked release inputs: {sorted(missing)}')
    files = {name: regular(ROOT/name) for name in TRACKED | AUTO}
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
