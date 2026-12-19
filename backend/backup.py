#!/usr/bin/env python3
"""Consistent SQLite backup helper; stdlib only."""
import argparse, sqlite3
from datetime import datetime, timezone
from pathlib import Path

def create_backup(db_path, backup_dir=None, keep=30):
    source=Path(db_path).expanduser().resolve()
    if not source.exists():return None
    target_dir=Path(backup_dir).expanduser().resolve() if backup_dir else source.parent/"Backups"
    target_dir.mkdir(parents=True,exist_ok=True)
    stamp=datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
    target=target_dir/f"vibrant-{stamp}.sqlite3"
    src=sqlite3.connect(str(source),timeout=15)
    dst=sqlite3.connect(str(target))
    try:src.backup(dst)
    finally:dst.close();src.close()
    # Keep the latest 30 local snapshots to avoid silently filling the laptop disk.
    backups=sorted(target_dir.glob("vibrant-*.sqlite3"),key=lambda p:p.stat().st_mtime,reverse=True)
    for stale in backups[max(1,int(keep)):]:
        try:stale.unlink()
        except OSError:pass
    return target

if __name__=="__main__":
    ap=argparse.ArgumentParser();ap.add_argument("db_path");ap.add_argument("--output-dir");ap.add_argument("--keep",type=int,default=30);args=ap.parse_args()
    result=create_backup(args.db_path,args.output_dir,args.keep)
    print(str(result) if result else "Database file not found; no backup made.")
