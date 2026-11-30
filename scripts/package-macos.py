#!/usr/bin/env python3
"""Offline, ad-hoc signed macOS kit. Run on a Mac able to execute the target architecture:
python3 scripts/package-macos.py [--arch arm64|x86_64]. `--list` prints the runtime
files the manifest resolves, `--check` compares them with scripts/kit-files.txt;
neither builds nor launches anything. Requires Apple CLT, Node 22+
and the project's locked YAML already installed. Reads the file list from Git's
index (scripts/kit-manifest.json); does not use npm or identities.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import runpy
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
# Derived from Node distribution files of the registry tarball verified against this SRI.
YAML_SRI = 'sha512-3NxN8+78OdzbT7C/WjGsyfPAtJaN3FNDsWxv7Y7mcDsT/oOmgW8BpyQQFFBnvZE3j9Y2Sdz1ULFLezL7Eb2yFw=='
YAML_TREE = '241bf5af111be43c00e1705fb59f0cc374b806161de8cdc8e4c56e6f6d22e56e'
UPDATE = 'Replace the app with a newer macOS release kit. Checkout self-update is unavailable in this installation.'


def regular(path):
    if path != path.resolve(strict=True) or not path.is_file():
        raise ValueError(f'Not a regular unlinked file: {path}')
    return path.read_bytes()


def resolve(check=True):
    # scripts/kit-manifest.json with its macOS rule, resolved against Git's index by
    # the Windows packager's resolver, then compared with scripts/kit-files.txt.
    # Loading it does not run the Windows packager.
    packager = runpy.run_path(str(ROOT/'scripts/package-windows.py'))
    files = packager['kit'](macos=True)
    if check:
        packager['compare']('macos', files)
    return files


def payload(runtime, files):
    data = {name: regular(ROOT/name) for name in files}
    lock = json.loads(data['package-lock.json'])['packages']
    dep = lock['node_modules/yaml']
    if (set(lock) != {'', 'node_modules/yaml'} or dep['integrity'] != YAML_SRI or
            dep['version'] != '2.9.1' or json.loads(data['package.json'])['dependencies'] != {'yaml': '2.9.1'}):
        raise ValueError('Production dependencies changed. Review the release allowlist and YAML pin.')
    pkg = Path(subprocess.check_output(['node', '-p', "require.resolve('yaml/package.json')"], cwd=ROOT, text=True).strip()).parent
    tree = {p.relative_to(pkg).as_posix(): regular(p) for p in (pkg/'dist').rglob('*.js')}
    tree.update({n: regular(pkg/n) for n in ['LICENSE', 'package.json', 'util.js']})
    digest = hashlib.sha256()
    for name, contents in sorted(tree.items()):
        digest.update(name.encode() + b'\0' + hashlib.sha256(contents).digest())
    if digest.hexdigest() != YAML_TREE:
        raise ValueError('Installed YAML runtime differs from the locked distribution')
    data.update({'node_modules/yaml/' + n: b for n, b in tree.items()})
    data['src/self-update/command.js'] = ('exports.run = async (_, out) => out(JSON.stringify({status:"unavailable",message:' + json.dumps(UPDATE) + '}));\n').encode()
    for name, contents in data.items():
        target = runtime/name
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(contents)


def build(arch):
    if platform.system() != 'Darwin':
        raise SystemExit('A macOS build host is required')
    subprocess.run(['node', '-e', 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'], check=True)
    files = resolve()
    dist = ROOT/'dist'
    if dist != dist.resolve():
        raise ValueError('Unsafe dist directory')
    dist.mkdir(exist_ok=True)
    # Stage and verify an actual archive before publishing its bytes to dist.
    with tempfile.TemporaryDirectory(dir=dist, prefix='mac-kit-') as scratch:
        stage = Path(scratch)
        app = stage/'DSHProxy.app'
        subprocess.run(['bash', str(ROOT/'app-macos/build.sh'), '--stage-release', arch, str(app)], check=True)
        exe = Path('Contents/MacOS/DSHProxy')
        actual = subprocess.check_output(['/usr/bin/lipo', '-archs', str(app/exe)], text=True).split()
        if actual != [arch]:
            raise ValueError(f'Wrong executable architecture: {actual}')
        plist = plistlib.loads((app/'Contents/Info.plist').read_bytes())
        if 'DSHProxyCheckout' in plist or plist.get('DSHProxyBundledRuntime') is not True:
            raise ValueError('Release config must select the embedded runtime')
        relative = Path('Contents/Resources/runtime')
        payload(app/relative, files)
        subprocess.run(['/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', str(app)], check=True)
        name = f'DSHProxy-macOS-{arch}.zip'
        archive = stage/name
        subprocess.run(['/usr/bin/ditto', '-c', '-k', '--norsrc', '--keepParent', str(app), str(archive)], check=True)
        moved = stage/'Relocated app with spaces'
        moved.mkdir()
        subprocess.run(['/usr/bin/ditto', '-x', '-k', str(archive), str(moved)], check=True)
        moved_app = moved/'DSHProxy.app'
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', str(moved_app)], check=True)
        # No real home, account, gateway, preferences, Git or network required.
        home = stage/'empty home'
        home.mkdir()
        env = {'PATH': os.environ['PATH'], 'HOME': str(home), 'DSHPROXY_HOME': str(home/'data'), 'DSHPROXY_CHECKOUT': str(ROOT)}
        runtime = moved_app/relative
        found = subprocess.check_output([str(moved_app/exe), '--print-runtime'], cwd=home, env=env, text=True).strip()
        if Path(found) != runtime:
            raise ValueError('Relocated app selected a different runtime')
        def js(args):
            return subprocess.check_output(['node', *args], cwd=runtime, env=env, text=True)
        js(['bin/dshproxy.js', '--help'])
        js(['--input-type=module', '-e', "import {createRequire} from 'node:module';import {resolve} from 'node:path';const r=createRequire(import.meta.url);if(r.resolve('yaml/package.json')!==resolve('node_modules/yaml/package.json')||r('yaml').parse('ok: true').ok!==true)throw Error('yaml');if(typeof r('./src/antigravity-cli/client.js').connect!=='function')throw Error('ACP client unavailable');await import('./integrations/dsh-video/index.js');const m=await import('./integrations/dsh-video/lib/auto-native-connection.js');if(m.createAutoNativeConnection()!==undefined)throw Error('unexpected Auto activation')"])
        for args in [['check'], ['install', '--sha', 'a'*40], ['result']]:
            if json.loads(js(['bin/dshproxy.js', 'self-update', *args])) != {'status':'unavailable','message':UPDATE}:
                raise ValueError('Unexpected checkout updater availability')
        checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
        sha = stage/(name + '.sha256')
        sha.write_text(f'{checksum}  {name}\n', encoding='ascii')
        os.replace(archive, dist/name)
        os.replace(sha, dist/sha.name)
        print(f'Passed relocated {arch} executable, signature, CLI, dependency, plugin and update checks.\n{checksum}  {name}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arch', choices=['arm64','x86_64'], default=platform.machine())
    parser.add_argument('--list', action='store_true', help='Print the runtime files the manifest resolves; build and launch nothing')
    parser.add_argument('--check', action='store_true', help='Compare them with scripts/kit-files.txt; build and launch nothing')
    args = parser.parse_args()
    try:
        if args.list:
            sys.stdout.write(''.join(name + '\n' for name in sorted(resolve(check=False))))
        elif args.check:
            print(f'{len(resolve())} runtime files match scripts/kit-files.txt')
        else:
            build(args.arch)
    except ValueError as error:
        sys.exit(f'package-macos.py: {error}')
