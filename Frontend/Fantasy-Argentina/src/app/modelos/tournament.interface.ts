import { TournamentStatus } from './domain-enums.types';
import { leagueI } from './league.interface';

export interface TournamentSettings {
  transferMode?: 'immediate' | 'deferred';
  participantLimit?: number | null;
  startAllowedAt?: string | null;
  registrationClosesAt?: string | null;
  registrationOpen?: boolean;
}

export interface tournamentI extends TournamentSettings {
  id?: number;
  name: string;
  league: number | leagueI;
  sport: string;
  creationDate: Date;
  initialBudget: number;
  squadSize: number;
  status: TournamentStatus;
  publicCode?: string;
  creatorUserId?: number | null;
  initialDrawState?: 'waiting' | 'drafting' | 'completed' | 'legacy';
  /** standard: balanced draw. draft: squads picked by turns, no late joins. */
  mode?: 'standard' | 'draft';
  initialDrawCompletedAt?: Date | null;
  clauseEnableDate?: Date;
  allowSquadChangesDuringMatchday: boolean;
  allowClauseExecutionDuringMatchday: boolean;
}
