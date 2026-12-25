-- Authorizations live only for the lifetime of a CLI session.
ALTER TABLE feishu_accounts ADD COLUMN principal TEXT;
UPDATE feishu_accounts SET requested=0 WHERE requested<>0;
