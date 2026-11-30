-- 封禁申诉补充账号标识（IDOK-664）
-- 封禁记录被撤销或清理后，仅凭记录编号无法反查申诉人账号，因此把申诉时填写的账号 UID 落库。
BEGIN;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS appeal_uid bigint;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS appeal_nickname text;
COMMENT ON COLUMN feedback.appeal_uid IS '申诉时填写的被误封账号 UID（默认带入登录账号，可修改）';
COMMENT ON COLUMN feedback.appeal_nickname IS '申诉时填写的被误封账号昵称（可选，同设备多账号时用于核对）';
COMMIT;
