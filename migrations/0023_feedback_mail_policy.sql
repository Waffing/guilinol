-- 反馈邮件只在「需要补充」和「上线致谢」时发（IDOK-663）；封禁申诉的处理结果照旧通知。
DROP TRIGGER IF EXISTS notify_feedback_event;
DROP TRIGGER IF EXISTS notify_feedback_message;
CREATE TRIGGER notify_feedback_event AFTER INSERT ON feedback_events WHEN NEW.status IN ('need_info','live','resolved','unbanned','upheld') OR (NEW.status IN ('rejected','duplicate') AND EXISTS(SELECT 1 FROM feedback WHERE id=NEW.feedback_id AND kind='封禁申诉')) BEGIN
 INSERT INTO feedback_mail(feedback_id,summary) VALUES(NEW.feedback_id,substr(NEW.message,1,200)) ON CONFLICT(feedback_id) DO UPDATE SET summary=CASE WHEN instr(summary,excluded.summary)>0 THEN summary ELSE substr(CASE WHEN summary='' THEN '' ELSE summary||char(10) END||excluded.summary,-200) END; END;
CREATE TRIGGER notify_feedback_message AFTER INSERT ON feedback_messages WHEN NEW.author_kind='admin' OR (NEW.author_kind='agent' AND (instr(NEW.body,'？')>0 OR instr(NEW.body,'?')>0)) BEGIN
 INSERT INTO feedback_mail(feedback_id,summary) VALUES(NEW.feedback_id,substr(NEW.body,1,200)) ON CONFLICT(feedback_id) DO UPDATE SET summary=CASE WHEN instr(summary,excluded.summary)>0 THEN summary ELSE substr(CASE WHEN summary='' THEN '' ELSE summary||char(10) END||excluded.summary,-200) END; END;
