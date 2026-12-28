-- DebugBridge Phase 4, Step 4.1: Add optional description column to workspaces
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS description TEXT;
