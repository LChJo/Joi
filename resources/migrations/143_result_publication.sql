-- A synthesis worker can finish before the harness creates its map. The owner's
-- explicit review still applies. This view changes publication only, never execution.
CREATE VIEW joi_pending_result_reviews AS
SELECT o.input_id AS goal_input_id,
       COALESCE(o.completion_key, 'legacy-outcome:' || o.result_revision || ':' || COALESCE(o.requirements_revision, 0) || ':' || o.completed_at) AS source_key
  FROM joi_current_goal_outcomes o
  JOIN joi_inbox_messages i ON i.input_id = o.input_id
  JOIN joi_goal_requirement_snapshots s ON s.goal_input_id = o.input_id AND s.revision = o.requirements_revision
 WHERE o.disposition = 'COMPLETED' AND o.completed_at >= COALESCE(i.reopened_at, i.created_at)
   AND NOT EXISTS (SELECT 1 FROM joi_harness_maps m WHERE m.goal_input_id = o.input_id AND m.status = 'CLEARED')
   AND EXISTS (SELECT 1 FROM json_each(s.requirements_json) item
                WHERE item.value->>'$.mandatory' = 1 AND item.value->>'$.acceptanceReview' IN ('USER_APPROVAL','INDEPENDENT_REVIEW'));

-- journal_goal_map_closed publishes the same source key once review completes.
CREATE TRIGGER journal_only_reviewed_results BEFORE INSERT ON joi_goal_result_history
WHEN EXISTS (SELECT 1 FROM joi_pending_result_reviews r WHERE r.goal_input_id=NEW.goal_input_id AND r.source_key=NEW.source_key)
BEGIN
  SELECT RAISE(IGNORE);
END;

-- Do not mutate the immutable journal of an upgraded profile.
CREATE VIEW joi_published_goal_results AS
SELECT h.* FROM joi_goal_result_history h
 WHERE NOT EXISTS (SELECT 1 FROM joi_pending_result_reviews r WHERE r.goal_input_id=h.goal_input_id AND r.source_key=h.source_key);
