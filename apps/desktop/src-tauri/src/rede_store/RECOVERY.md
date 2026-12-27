# Restoring the desktop workspace

Before an existing database is upgraded to schema v2, the desktop app creates a checked SQLite snapshot alongside `tutorio.db`. Its name is `tutorio.before-rede-v2-<timestamp>.db`. The timestamp is Unix time in nanoseconds. New installations without an existing database skip this step. A v1 database is snapshotted before the v2 source index migration; the migration and version update run in one transaction.

The snapshot includes committed SQLite changes from the write-ahead log. It predates the webview import. The original webview data remains in its profile. Keep that profile, the attachments directory and any exported notes with the workspace. A database snapshot alone cannot recover external files.

## Restore a pre-upgrade snapshot

1. Close every desktop and ACP process using this workspace. Save any recent edits separately first. Restoring returns the database to the time of the snapshot.
2. Copy the entire app data directory and webview profile to a private recovery location. Include the current database, any sidecar files and the attachment directories.
3. In the original app data directory, move `tutorio.db`, `tutorio.db-wal`, `tutorio.db-shm` and `tutorio.db-journal` if present together into a separate empty directory. Keep them together for rollback.
4. Copy the selected snapshot into the original location as `tutorio.db`. Leave the snapshot untouched. Never attach the displaced database's sidecars to the restored file.
5. With a SQLite client, run `PRAGMA integrity_check;` on the restored file and confirm the single result is `ok`. If it fails, stop and restore the displaced set. Otherwise open the compatible desktop version and verify courses and drafts. Opening the upgraded app will take another snapshot and repeat migration from that profile's legacy data.

The test `rede_store::tests::restore_snapshot_includes_uncheckpointed_wal_and_skips_empty_or_current_database` exercises the snapshot, displacement, copy, integrity check and data verification against an on-disk database with uncheckpointed changes.

## Recover the original webview import

After a successful import, the row returned by `SELECT raw FROM rede_import WHERE id = 1;` contains the exact input strings in a JSON envelope. The root field contains the original workspace string or null. Each studies entry contains a raw study string keyed by thread ID, including orphaned studies. Read this row from a private copy of the upgraded database. It may contain sensitive study material. Editing the marker or revision by hand could cause a conflicting import.

A failed import rolls back the marker and all new content. Preserve the webview profile and use the recovery export before attempting repairs. A revision conflict means another window has written changes. Export the unsaved work before reloading the latest snapshot.
