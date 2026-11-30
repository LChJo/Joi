-- The statistics read token changes with every persisted fact consumed by its snapshot.
INSERT INTO read_projection_versions VALUES ('statistics_facts', lower(hex(randomblob(16))));

CREATE TRIGGER projection_statistics_statistics_metadata_insert AFTER INSERT ON statistics_metadata
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_statistics_metadata_update AFTER UPDATE ON statistics_metadata
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_statistics_metadata_delete AFTER DELETE ON statistics_metadata
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_usage_invocations_insert AFTER INSERT ON usage_invocations
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_usage_invocations_update AFTER UPDATE ON usage_invocations
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_usage_invocations_delete AFTER DELETE ON usage_invocations
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_usage_observations_insert AFTER INSERT ON usage_observations
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_usage_observations_update AFTER UPDATE ON usage_observations
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_usage_observations_delete AFTER DELETE ON usage_observations
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_inbox_messages_insert AFTER INSERT ON joi_inbox_messages
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_inbox_messages_update AFTER UPDATE OF input_id,workbench_id,goal_input_id,status,canceled_at,failed_at ON joi_inbox_messages
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_inbox_messages_delete AFTER DELETE ON joi_inbox_messages
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_outcomes_insert AFTER INSERT ON joi_goal_outcomes
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_outcomes_update AFTER UPDATE OF input_id,result_revision,requirements_revision,disposition,completed_at ON joi_goal_outcomes
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_outcomes_delete AFTER DELETE ON joi_goal_outcomes
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_requirements_insert AFTER INSERT ON joi_goal_requirements
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_requirements_update AFTER UPDATE OF goal_input_id,revision,processed_source_revision ON joi_goal_requirements
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_requirements_delete AFTER DELETE ON joi_goal_requirements
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_requirement_sources_insert AFTER INSERT ON joi_goal_requirement_sources
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_requirement_sources_update AFTER UPDATE OF goal_input_id,source_revision,kind ON joi_goal_requirement_sources
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_requirement_sources_delete AFTER DELETE ON joi_goal_requirement_sources
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_turn_completions_insert AFTER INSERT ON joi_turn_completions
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_turn_completions_update AFTER UPDATE OF input_id,outcome_kind,completed_at ON joi_turn_completions
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_turn_completions_delete AFTER DELETE ON joi_turn_completions
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_result_sets_insert AFTER INSERT ON joi_goal_result_sets
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_result_sets_update AFTER UPDATE OF original_input_id,revision ON joi_goal_result_sets
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_result_sets_delete AFTER DELETE ON joi_goal_result_sets
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_harness_maps_insert AFTER INSERT ON joi_harness_maps
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_harness_maps_update AFTER UPDATE OF goal_input_id,destination,status,cleared_at ON joi_harness_maps
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_harness_maps_delete AFTER DELETE ON joi_harness_maps
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_execution_gates_insert AFTER INSERT ON joi_goal_execution_gates
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_execution_gates_update AFTER UPDATE OF goal_input_id,status ON joi_goal_execution_gates
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_joi_goal_execution_gates_delete AFTER DELETE ON joi_goal_execution_gates
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_work_items_insert AFTER INSERT ON work_items
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_work_items_update AFTER UPDATE OF input_id,status ON work_items
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_work_items_delete AFTER DELETE ON work_items
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_workbenches_insert AFTER INSERT ON workbenches
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_workbenches_update AFTER UPDATE OF workbench_id,name,status ON workbenches
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;

CREATE TRIGGER projection_statistics_workbenches_delete AFTER DELETE ON workbenches
BEGIN
  UPDATE read_projection_versions SET revision = lower(hex(randomblob(16))) WHERE projection_id = 'statistics_facts';
END;
