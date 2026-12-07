ALTER TABLE tournament
  ADD transfer_mode VARCHAR(255) NOT NULL DEFAULT 'immediate',
  ADD participant_limit INT NULL,
  ADD start_allowed_at DATETIME NULL,
  ADD registration_closes_at DATETIME NULL,
  ADD registration_open TINYINT(1) NOT NULL DEFAULT 1;

CREATE TABLE pending_transfer (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tournament_id INT UNSIGNED NOT NULL,
  matchday_id INT UNSIGNED NOT NULL,
  buyer_id INT UNSIGNED NOT NULL,
  seller_id INT UNSIGNED NOT NULL,
  real_player_id INT UNSIGNED NOT NULL,
  negotiation_id INT UNSIGNED NULL,
  amount DOUBLE NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  UNIQUE KEY pending_transfer_tournament_player (tournament_id, real_player_id),
  KEY pending_transfer_matchday (matchday_id),
  FOREIGN KEY (tournament_id) REFERENCES tournament(id) ON DELETE CASCADE,
  FOREIGN KEY (matchday_id) REFERENCES matchday(id) ON DELETE RESTRICT,
  FOREIGN KEY (buyer_id) REFERENCES participant(id) ON DELETE CASCADE,
  FOREIGN KEY (seller_id) REFERENCES participant(id) ON DELETE CASCADE,
  FOREIGN KEY (real_player_id) REFERENCES real_player(id) ON DELETE RESTRICT,
  FOREIGN KEY (negotiation_id) REFERENCES negotiation(id) ON DELETE RESTRICT
);
