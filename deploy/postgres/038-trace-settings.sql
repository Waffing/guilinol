-- 暗水印全局开关（IDOK-705）：单例表持久化，默认开启；开关变更审计记入 admin_audit
CREATE TABLE IF NOT EXISTS trace_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT true,
    updated_at bigint NOT NULL DEFAULT unixepoch(),
    updated_by text NOT NULL DEFAULT ''
);
