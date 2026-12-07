export interface MatchdaySummary {
  tournamentName: string;
  round: number;
  season: string;
  ranking: Array<{ name: string; rank: number; points: number; movement: number | null }>;
  winners: Array<{ player: string; winner: string }>;
  transfers: Array<{ player: string; from: string; to: string }>;
}
