import { TournamentStatus } from './domain-enums.types';
import { TournamentSettings } from './tournament.interface';
export interface addTournamentI extends TournamentSettings {
  name: string;
  league: number;
  sport: string;
  initialBudget: number;
  squadSize: number;
  /** Server-controlled; only a superadmin may send it. */
  status?: TournamentStatus;
  publicCode?: string;
  mode?: 'standard' | 'draft';
  clauseWaitDays?: number;
  creatorUserId?: number;
  allowSquadChangesDuringMatchday?: boolean;
  allowClauseExecutionDuringMatchday?: boolean;
  sportId?: number;
  competitionId?: number;
}
