-- Orphan material keys can outlive a sidebar row. Only the study owns these rows.
CREATE TABLE IF NOT EXISTS rede_study_threads (
  thread_id TEXT PRIMARY KEY, active_note INTEGER, card_position INTEGER,
  has_notes INTEGER NOT NULL, has_cards INTEGER NOT NULL, has_learned INTEGER NOT NULL,
  has_chats INTEGER NOT NULL, extra TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rede_study_documents (
  document_id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL REFERENCES rede_study_threads(thread_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, title TEXT NOT NULL, extra TEXT NOT NULL,
  UNIQUE(thread_id,ordinal)
);
CREATE TABLE IF NOT EXISTS rede_study_sections (
  section_id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES rede_study_documents(document_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, heading TEXT NOT NULL, markdown TEXT NOT NULL,
  UNIQUE(document_id,ordinal)
);
CREATE TABLE IF NOT EXISTS rede_study_versions (
  document_id INTEGER NOT NULL REFERENCES rede_study_documents(document_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL,
  saved_at INTEGER NOT NULL, extra TEXT NOT NULL,
  PRIMARY KEY(document_id, ordinal)
);
CREATE TABLE IF NOT EXISTS rede_study_drafts (
  thread_id TEXT PRIMARY KEY REFERENCES rede_study_threads(thread_id) ON DELETE CASCADE,
  title TEXT NOT NULL, markdown TEXT NOT NULL, extra TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rede_study_chats (
  thread_id TEXT NOT NULL REFERENCES rede_study_threads(thread_id) ON DELETE CASCADE,
  scope TEXT NOT NULL, PRIMARY KEY(thread_id, scope)
);
CREATE TABLE IF NOT EXISTS rede_study_messages (
  thread_id TEXT NOT NULL, scope TEXT NOT NULL, ordinal INTEGER NOT NULL,
  role TEXT NOT NULL, message TEXT NOT NULL, extra TEXT NOT NULL,
  PRIMARY KEY(thread_id,scope,ordinal),
  FOREIGN KEY(thread_id,scope) REFERENCES rede_study_chats(thread_id,scope) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS rede_study_cards (
  thread_id TEXT NOT NULL REFERENCES rede_study_threads(thread_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, front TEXT NOT NULL, back TEXT NOT NULL, learned_order INTEGER,
  PRIMARY KEY(thread_id,ordinal)
);
CREATE TABLE IF NOT EXISTS rede_study_attempts (
  thread_id TEXT NOT NULL REFERENCES rede_study_threads(thread_id) ON DELETE CASCADE,
  kind TEXT NOT NULL, current_question INTEGER NOT NULL, deadline INTEGER,
  submitted INTEGER NOT NULL, extra TEXT NOT NULL, PRIMARY KEY(thread_id, kind)
);
-- Assessment items are immutable snapshots, not references to the editable deck.
CREATE TABLE IF NOT EXISTS rede_study_questions (
  thread_id TEXT NOT NULL, kind TEXT NOT NULL, ordinal INTEGER NOT NULL,
  prompt TEXT NOT NULL, answer TEXT NOT NULL, options TEXT NOT NULL, response TEXT,
  extra TEXT NOT NULL, PRIMARY KEY(thread_id,kind,ordinal),
  FOREIGN KEY(thread_id,kind) REFERENCES rede_study_attempts(thread_id,kind) ON DELETE CASCADE
);
