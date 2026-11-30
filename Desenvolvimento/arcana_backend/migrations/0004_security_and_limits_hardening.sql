-- Migração 0004: Tabela de votos únicos por usuário no fórum e índice único de ficha por campanha
CREATE TABLE IF NOT EXISTS forum_votes (
  topic_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (topic_id, user_id),
  FOREIGN KEY (topic_id) REFERENCES forum_topics(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_characters_user_campaign
  ON characters(campaign_id, user_id);
