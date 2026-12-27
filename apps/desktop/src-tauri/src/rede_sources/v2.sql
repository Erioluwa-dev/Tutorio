CREATE TABLE rede_sources (
    id TEXT PRIMARY KEY NOT NULL,
    course_id TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('material','past_paper','note','guide')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1))
);
CREATE INDEX rede_sources_course ON rede_sources(course_id, removed, enabled);
CREATE TABLE rede_source_passages (
    source_id TEXT NOT NULL REFERENCES rede_sources(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    section TEXT NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY(source_id, revision, position)
);
CREATE VIRTUAL TABLE rede_source_fts USING fts5(
    source_id UNINDEXED,
    revision UNINDEXED,
    position UNINDEXED,
    title,
    section,
    body,
    tokenize='unicode61'
);
