"""Fetch pinned, verified rclone binaries and the Windows driver for CI."""
import hashlib
import io
import pathlib
import sys
import urllib.request
import zipfile

VERSION = 'v1.76.0'
BASE = f'https://github.com/rclone/rclone/releases/download/{VERSION}'
VENDOR = pathlib.Path(__file__).resolve().parent.parent / 'vendor'


def download(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'Tele2Drive-CI'})
    with urllib.request.urlopen(request, timeout=120) as response:
        return response.read()


def verified(data, checksum):
    if hashlib.sha256(data).hexdigest() != checksum.lower():
        raise RuntimeError('Vendor binary checksum mismatch')
    return data


def rclone(platform, destination, checksums):
    name = f'rclone-{VERSION}-{platform}.zip'
    archive = verified(download(f'{BASE}/{name}'), checksums[name])
    binary = 'rclone.exe' if platform.startswith('windows') else 'rclone'
    with zipfile.ZipFile(io.BytesIO(archive)) as package:
        data = package.read(f'rclone-{VERSION}-{platform}/{binary}')
    target = VENDOR / destination
    target.write_bytes(data)
    target.chmod(0o755)


def main():
    VENDOR.mkdir(exist_ok=True)
    checksums = {}
    for line in download(f'{BASE}/SHA256SUMS').decode().splitlines():
        parts = line.split(maxsplit=1)
        if len(parts) == 2:
            checksums[parts[1].lstrip('*')] = parts[0]
    platform = sys.argv[1]
    if platform == 'windows':
        rclone('windows-amd64', 'rclone.exe', checksums)
        url = 'https://github.com/winfsp/winfsp/releases/download/v2.2/winfsp-2.2.26323.msi'
        (VENDOR / 'winfsp.msi').write_bytes(verified(download(url),
            '36ce01f9eedbbe6842b7fb4bedc79d7d4f71983e8aceb6877b46a07b331c7e19'))
    elif platform == 'macos':
        rclone('osx-amd64', 'rclone-x64', checksums)
        rclone('osx-arm64', 'rclone-arm64', checksums)
    elif platform == 'linux':
        rclone('linux-amd64', 'rclone', checksums)
    else:
        raise ValueError(f'Unsupported platform: {platform}')


if __name__ == '__main__':
    main()
