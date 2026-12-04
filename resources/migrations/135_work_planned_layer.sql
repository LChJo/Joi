ALTER TABLE work_items ADD COLUMN planned_layer INTEGER
  CHECK (planned_layer IS NULL OR (typeof(planned_layer) = 'integer' AND planned_layer BETWEEN 1 AND 9007199254740991));
