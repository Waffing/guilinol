-- 036-feedback-mail-policy.sql（与 migrations/0023_feedback_mail_policy.sql 等价，可重复执行）
-- 反馈邮件只在「需要补充」和「上线致谢」时发（IDOK-663）；封禁申诉的处理结果照旧通知。
CREATE OR REPLACE FUNCTION queue_feedback_mail() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE message_text text;
BEGIN
 IF TG_TABLE_NAME='feedback_events' THEN
  IF NOT (NEW.status IN ('need_info','live','resolved','unbanned','upheld')
   OR (NEW.status IN ('rejected','duplicate') AND EXISTS(SELECT 1 FROM feedback WHERE id=NEW.feedback_id AND kind='封禁申诉'))) THEN
   RETURN NEW;
  END IF;
  message_text=NEW.message;
 ELSE
  IF NOT (NEW.author_kind='admin' OR (NEW.author_kind='agent' AND (strpos(NEW.body,'？')>0 OR strpos(NEW.body,'?')>0))) THEN
   RETURN NEW;
  END IF;
  message_text=NEW.body;
 END IF;
 INSERT INTO feedback_mail(feedback_id,summary) VALUES(NEW.feedback_id,left(message_text,200))
 ON CONFLICT(feedback_id) DO UPDATE SET summary=CASE WHEN strpos(feedback_mail.summary,excluded.summary)>0 THEN feedback_mail.summary
  ELSE right(CASE WHEN feedback_mail.summary='' THEN '' ELSE feedback_mail.summary||chr(10) END||excluded.summary,200) END;
 RETURN NEW;
END $$;
