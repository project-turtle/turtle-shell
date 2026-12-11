#!/usr/bin/env python3
"""Fetch pinned Meson git-wrap subprojects into a staged source tree.

Used by .copr/Makefile (during COPR's make_srpm step, which has network access)
so the RPM %build step can compile completely offline with --wrap-mode=nodownload.
"""

import argparse
import configparser
import pathlib
import shutil
import subprocess
import sys

REQUIRED_WRAPS = [
    'subprojects/gvc.wrap',
    'subprojects/libshew.wrap',
    'turtle-settings/subprojects/gvc.wrap',
    'turtle-settings/subprojects/libgxdp.wrap',
]


def fetch_wrap(root: pathlib.Path, rel_wrap: str, cache_dir: pathlib.Path | None) -> None:
    wrap_path = root / rel_wrap
    if not wrap_path.is_file():
        raise FileNotFoundError(f'missing wrap file: {wrap_path}')

    cfg = configparser.ConfigParser(interpolation=None)
    cfg.read(wrap_path, encoding='utf-8')
    if 'wrap-git' not in cfg:
        raise ValueError(f'{wrap_path} is not a [wrap-git] file')

    sec = cfg['wrap-git']
    url = sec['url'].strip()
    rev = sec['revision'].strip()
    dirname = sec.get('directory', wrap_path.stem).strip()
    dest = wrap_path.parent / dirname

    if rev.upper() == 'HEAD' or len(rev) < 7:
        raise ValueError(f'{rel_wrap} must be pinned to a commit SHA, got {rev!r}')

    if dest.exists():
        shutil.rmtree(dest)

    # Optionally reuse a local git clone cache (speeds up repeated VM builds).
    if cache_dir is not None:
        key = f'{rel_wrap.replace("/", "_")}-{rev[:12]}'
        cached = cache_dir / key
        if not cached.is_dir():
            cached.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache_dir / f'.{key}.tmp'
            if tmp.exists():
                shutil.rmtree(tmp)
            _git_fetch_pinned(url, rev, tmp)
            tmp.rename(cached)
        shutil.copytree(cached, dest, symlinks=True)
    else:
        _git_fetch_pinned(url, rev, dest)

    print(f'vendored {rel_wrap} -> {dest.relative_to(root)} ({rev[:12]})')


def _git_fetch_pinned(url: str, rev: str, dest: pathlib.Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run(['git', 'init', '-q'], cwd=dest, check=True)
    subprocess.run(['git', 'remote', 'add', 'origin', url], cwd=dest, check=True)
    subprocess.run(['git', 'fetch', '-q', '--depth', '1', 'origin', rev], cwd=dest, check=True)
    subprocess.run(['git', 'checkout', '-q', 'FETCH_HEAD'], cwd=dest, check=True)
    shutil.rmtree(dest / '.git')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=pathlib.Path,
                        help='Staged turtle-shell source directory')
    parser.add_argument('--cache-dir', type=pathlib.Path, default=None,
                        help='Optional cache directory for fetched subprojects')
    args = parser.parse_args()

    for rel_wrap in REQUIRED_WRAPS:
        fetch_wrap(args.root, rel_wrap, args.cache_dir)

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
