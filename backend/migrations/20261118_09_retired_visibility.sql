-- Retired participants keep read access to their tournament and may hide it from their own list.
-- Purely visual for that user: no tournament, squad, ledger or rival data is changed.
-- Apply once, after 08 and before running this version.
ALTER TABLE participant ADD hidden_at DATETIME NULL;
