"""One-time setup: lets Chrome start the Toolnest helper by itself.

    python bridge/install.py            set up (safe to run again)
    python bridge/install.py --remove   undo

It creates bridge/.venv, writes two small files to bridge/.host and registers the helper with
Chrome for your user account only. No admin rights are needed.
"""
import base64
import hashlib
import json
import os
import subprocess
import sys
import venv
from pathlib import Path

NAME = 'com.toolnest.helper'
ROOT = Path(__file__).resolve().parent
HOST = ROOT / '.host'
MANIFEST = HOST / f'{NAME}.json'
WINDOWS = sys.platform == 'win32'
PYTHON = ROOT / '.venv' / ('Scripts/python.exe' if WINDOWS else 'bin/python')
REG_KEY = rf'Software\Google\Chrome\NativeMessagingHosts\{NAME}'


def extension_id():
    """Chrome derives the id from the public key in the extension's manifest."""
    key = json.loads((ROOT.parent / 'static/manifest.json').read_text(encoding='utf-8'))['key']
    return ''.join(chr(ord('a') + int(c, 16)) for c in hashlib.sha256(base64.b64decode(key)).hexdigest()[:32])


def manifest_link():
    """macOS and Linux: Chrome looks for the manifest in a fixed folder."""
    base = 'Library/Application Support/Google/Chrome' if sys.platform == 'darwin' else '.config/google-chrome'
    return Path.home() / base / 'NativeMessagingHosts' / MANIFEST.name


def install():
    if sys.version_info < (3, 11):
        sys.exit('Python 3.11 or later is required.')
    if not PYTHON.exists():
        print('Creating the Python environment...')
        venv.create(ROOT / '.venv', with_pip=True)
    print('Installing requirements...')
    subprocess.run([str(PYTHON), '-m', 'pip', 'install', '-q', '--disable-pip-version-check', '-r', str(ROOT / 'requirements.txt')], check=True)
    HOST.mkdir(exist_ok=True)
    launcher = HOST / ('run.bat' if WINDOWS else 'run.sh')
    if WINDOWS:
        launcher.write_text('@"%~dp0..\\.venv\\Scripts\\python.exe" -u "%~dp0..\\native_host.py"\n', encoding='ascii')
    else:
        launcher.write_text('#!/bin/sh\ncd "$(dirname "$0")/.." && exec .venv/bin/python -u native_host.py\n', encoding='ascii')
        launcher.chmod(0o755)
    text = json.dumps({'name': NAME, 'description': 'Toolnest agent helper', 'path': str(launcher), 'type': 'stdio',
                       'allowed_origins': [f'chrome-extension://{extension_id()}/']}, indent=2)
    MANIFEST.write_text(text, encoding='utf-8')
    if WINDOWS:
        import winreg
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_KEY) as key:
            winreg.SetValueEx(key, '', 0, winreg.REG_SZ, str(MANIFEST))
    else:
        manifest_link().parent.mkdir(parents=True, exist_ok=True)
        manifest_link().write_text(text, encoding='utf-8')
    print(f'Done. Chrome now starts the helper when Toolnest ({extension_id()}) needs it.')
    print('Run this again only if you move this folder.')


def remove():
    if WINDOWS:
        import winreg
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REG_KEY)
        except FileNotFoundError:
            pass
    else:
        manifest_link().unlink(missing_ok=True)
    print('Removed. Chrome can no longer start the helper. You can delete bridge/.venv and bridge/.host.')


if __name__ == '__main__':
    remove() if '--remove' in sys.argv[1:] else install()
