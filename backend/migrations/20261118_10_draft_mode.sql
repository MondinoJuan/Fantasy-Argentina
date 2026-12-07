-- Draft mode: players picked by turns at the start of a tournament.
-- Apply once, after 09, before running this version. Existing tournaments stay in standard mode.
ALTER TABLE tournament
  ADD mode VARCHAR(16) NOT NULL DEFAULT 'standard',
  ADD draft_order JSON NULL,
  ADD draft_pick_deadline DATETIME NULL;
ALTER TABLE participant ADD ready_at DATETIME NULL;

CREATE TABLE draft_pick (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  tournament_id INT UNSIGNED NOT NULL,
  participant_id INT UNSIGNED NOT NULL,
  real_player_id INT UNSIGNED NULL,
  pick_number INT NOT NULL,
  phase VARCHAR(16) NOT NULL,
  skipped TINYINT(1) NOT NULL DEFAULT 0,
  picked_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY draft_pick_tournament_pick_number_unique (tournament_id, pick_number),
  CONSTRAINT draft_pick_tournament_fk FOREIGN KEY (tournament_id) REFERENCES tournament(id) ON DELETE CASCADE,
  CONSTRAINT draft_pick_participant_fk FOREIGN KEY (participant_id) REFERENCES participant(id) ON DELETE CASCADE,
  CONSTRAINT draft_pick_real_player_fk FOREIGN KEY (real_player_id) REFERENCES real_player(id) ON DELETE RESTRICT
);
