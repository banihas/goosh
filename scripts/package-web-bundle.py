#!/usr/bin/env python3
"""Packages apps/web/dist into a deterministic static-site zip.

Every entry is sorted, stored with normalized permissions and a fixed timestamp
(1980-01-01 00:00:00), and compressed with the same deflate settings, so two
builds of identical dist output produce byte-identical Goosh-web.zip archives.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import zipfile
from pathlib import Path

FIXED_DATE_TIME = (1980, 1, 1, 0, 0, 0)
FIXED_MODE = 0o100644


def add_tree(zf: zipfile.ZipFile, root: Path, relative: Path) -> int:
    source = root / relative
    if not source.exists():
        raise FileNotFoundError(f"missing web build output: {source}")
    count = 0
    entries = []
    for dirpath, dirnames, filenames in os.walk(source):
        dirnames.sort()
        for filename in sorted(filenames):
            full = Path(dirpath) / filename
            if full.is_symlink():
                raise ValueError(f"refusing to package symlink in web dist: {full}")
            arcname = str((relative / full.relative_to(source)).as_posix())
            entries.append((arcname, full))
    for arcname, full in sorted(entries):
        info = zipfile.ZipInfo(arcname, date_time=FIXED_DATE_TIME)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.create_system = 3
        info.external_attr = FIXED_MODE << 16
        data = full.read_bytes()
        zf.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        count += 1
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description="Create a deterministic Goosh-web.zip from apps/web/dist")
    parser.add_argument("--dist", default="apps/web/dist", help="Vite build output directory")
    parser.add_argument("--out", required=True, help="Output zip path")
    args = parser.parse_args()

    dist = Path(args.dist)
    if not dist.is_dir():
        print(f"package-web-bundle: dist directory not found: {dist}", file=sys.stderr)
        return 1
    if not (dist / "index.html").is_file():
        print(f"package-web-bundle: {dist}/index.html is missing; run pnpm -C apps/web build first", file=sys.stderr)
        return 1

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.name}.tmp.{os.getpid()}")
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            count = add_tree(zf, dist, Path("."))
        if count == 0:
            raise ValueError("web dist is empty")
        os.replace(tmp, out)
    except Exception as error:  # noqa: BLE001 - report and fail closed
        try:
            tmp.unlink()
        except FileNotFoundError:
            pass
        print(f"package-web-bundle: {error}", file=sys.stderr)
        return 1

    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    print(f"Wrote {out} ({count} files, sha256 {digest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
