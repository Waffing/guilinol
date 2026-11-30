-- 封禁申诉补充账号标识（IDOK-664）：记录被清理后仍可核对申诉账号
ALTER TABLE feedback ADD COLUMN appeal_uid INTEGER;
ALTER TABLE feedback ADD COLUMN appeal_nickname TEXT;
