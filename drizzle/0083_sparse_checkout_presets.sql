CREATE TABLE sparse_checkout_presets (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK(length(scope) = 64),
  id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  mode TEXT NOT NULL CHECK(mode IN ('cone', 'non-cone')),
  rules TEXT NOT NULL,
  PRIMARY KEY (project_id, scope, id)
);
