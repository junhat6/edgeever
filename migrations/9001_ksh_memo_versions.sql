-- KSH: 同時編集の合成と「誰がどこを変えたか」のための版の記録。本家の番号とぶつからないよう 9000 番台を使う。
CREATE TABLE ksh_memo_versions (
  memo_id TEXT NOT NULL REFERENCES memos(id) ON UPDATE CASCADE ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  title TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  content_json TEXT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (memo_id, revision)
) WITHOUT ROWID;

CREATE TABLE ksh_memo_reads (
  user_id TEXT NOT NULL,
  memo_id TEXT NOT NULL REFERENCES memos(id) ON UPDATE CASCADE ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (user_id, memo_id)
) WITHOUT ROWID;

-- 切り替えの時点の中身を、合成の土台として残す。
INSERT INTO ksh_memo_versions (memo_id, revision, title, tags_json, content_json, actor_type, actor_id, created_at) SELECT m.id, c.revision, m.title, m.tags_json, CASE WHEN c.shared_table_revision IS NULL THEN c.content_json END, 'system', NULL, c.updated_at FROM memos m JOIN memo_contents c ON c.memo_id = m.id;

-- 本文の書き込みは、どの道 (画面・AI・復元・統合) でも最後に audit_events へ 1 行入る。そこに乗せると本家のコードを触らずに済む。
CREATE TRIGGER trg_ksh_memo_versions AFTER INSERT ON audit_events WHEN NEW.entity_type = 'memo' BEGIN INSERT OR IGNORE INTO ksh_memo_versions (memo_id, revision, title, tags_json, content_json, actor_type, actor_id, created_at) SELECT m.id, c.revision, m.title, m.tags_json, CASE WHEN c.shared_table_revision IS NULL THEN c.content_json END, NEW.actor_type, NEW.actor_id, NEW.created_at FROM memos m JOIN memo_contents c ON c.memo_id = m.id WHERE m.id = NEW.entity_id; END;
