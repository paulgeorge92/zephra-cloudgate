"""Write normalized release archives from an allowlisted build directory."""

import gzip
import shutil
import sys
import tarfile
import time
import zipfile
from pathlib import Path

folder, destination, epoch = sys.argv[1:]
root = Path(folder)
timestamp = int(epoch)
files = sorted(root.rglob("*"), key=lambda item: item.relative_to(root).as_posix())
if any(item.is_symlink() for item in files):
    sys.exit("Release payload contains a symbolic link.")
files = [item for item in files if item.is_file()]

if destination.endswith(".zip"):
    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for item in files:
            info = zipfile.ZipInfo(item.relative_to(root).as_posix(), time.gmtime(max(timestamp, 315532800))[:6])
            info.create_system = 3
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o100755 if item.suffix == ".sh" else 0o100644) << 16
            info.file_size = item.stat().st_size
            with item.open("rb") as source, archive.open(info, "w") as target:
                shutil.copyfileobj(source, target)
else:
    with open(destination, "xb") as target, gzip.GzipFile(filename="", mode="wb", fileobj=target, mtime=timestamp) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
            for item in files:
                info = tarfile.TarInfo(item.relative_to(root).as_posix())
                info.size = item.stat().st_size
                info.mtime = timestamp
                info.mode = 0o755 if item.suffix == ".sh" else 0o644
                with item.open("rb") as source:
                    archive.addfile(info, source)
