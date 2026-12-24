-- After load/contest.js: every number but the first two must be 0. psql -v contest=1 -f load/check.sql
WITH s AS (SELECT * FROM submissions WHERE contest_id = :contest), c AS (SELECT * FROM contests WHERE id = :contest)
SELECT (SELECT count(*) FROM s) AS stored,
       (SELECT count(DISTINCT user_id) FROM s) AS people,
       (SELECT count(*) FROM s WHERE (SELECT count(*) FROM judgings WHERE submission_id = s.id AND status = 'done' AND verdict <> 'judge_error') <> 1) AS not_judged_once,
       (SELECT count(*) FROM (SELECT 1 FROM s GROUP BY user_id, source HAVING count(*) > 1) d) AS duplicates,
       (SELECT count(*) FROM s, c WHERE s.created_at < starts_at OR s.created_at >= ends_at) AS outside_the_contest,
       (SELECT count(*) FROM s JOIN judgings j ON j.submission_id = s.id
        WHERE (j.verdict = 'accepted') <> (s.source LIKE '%a + b%')) AS wrong_verdicts,
       (SELECT count(*) FROM registrations r WHERE contest_id = :contest AND NOT EXISTS (SELECT 1 FROM drafts WHERE contest_id = :contest AND user_id = r.user_id)) AS without_a_draft;
