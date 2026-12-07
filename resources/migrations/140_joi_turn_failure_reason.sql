-- A turn owns its own bounded public failure classification.
ALTER TABLE joi_turns ADD COLUMN public_failure_reason_code TEXT
  CHECK(public_failure_reason_code IN ('goal_independent_review_assignment_invalid','goal_requirements_reply_unassigned'));
