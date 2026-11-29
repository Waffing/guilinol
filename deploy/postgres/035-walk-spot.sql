-- 035-walk-spot.sql（与 migrations/0022_walk_spot.sql 等价）
-- 上次退出的位置（IDOK-620）：个人模式落点 / 游览模式镜头，每个账号每个模式一行。
CREATE TABLE IF NOT EXISTS walk_spot (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  saved_at   BIGINT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, mode)
);
