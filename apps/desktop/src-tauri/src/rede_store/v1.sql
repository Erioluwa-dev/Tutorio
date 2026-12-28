CREATE TABLE rede_workspace (
    id INTEGER PRIMARY KEY CHECK(id=1),
    version INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    settings TEXT
);
INSERT INTO rede_workspace(id,version,revision) VALUES(1,1,0);
CREATE TABLE rede_import (
    id INTEGER PRIMARY KEY CHECK(id=1),
    raw TEXT NOT NULL
);
CREATE TABLE rede_threads (
    id TEXT PRIMARY KEY NOT NULL,
    position INTEGER NOT NULL,
    metadata TEXT NOT NULL
);
CREATE TABLE rede_messages (
    thread_id TEXT NOT NULL REFERENCES rede_threads(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(thread_id, position)
);
CREATE TABLE rede_drafts (
    thread_id TEXT PRIMARY KEY NOT NULL REFERENCES rede_threads(id) ON DELETE CASCADE,
    content TEXT NOT NULL
);
CREATE TABLE rede_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    position INTEGER NOT NULL,
    body TEXT NOT NULL
);
