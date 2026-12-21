import type { PickerOption } from '../../components/entity-picker/entity-picker.component';
import type { ActionField } from './superadmin-actions.config';

/** Kind of persisted record a form field refers to, and which of its ids the field stores. */
export type PickerKind = 'leagueApi' | 'leagueDb' | 'ultSeason' | 'matchday' | 'match' | 'sport';

export interface PickerFieldConfig {
  kind: PickerKind;
  /** The record may legitimately be missing from the database (e.g. registering it for the first time). */
  allowManual?: boolean;
  startManual?: boolean;
  optional?: boolean;
  manualHint?: string;
}

export const PICKER_FIELDS: Partial<Record<ActionField, PickerFieldConfig>> = {
  leagueIdEnApi: { kind: 'leagueApi', allowManual: true, manualHint: 'ID de la competencia en SportsApiPro.' },
  competitionId: { kind: 'leagueApi', allowManual: true, manualHint: 'ID de la competencia en SportsApiPro.' },
  // Registering a league: usually not persisted yet, but an existing one can be re-synced.
  idEnApi: { kind: 'leagueApi', allowManual: true, startManual: true, manualHint: 'ID de la competencia en SportsApiPro (liga nueva).' },
  leagueId: { kind: 'leagueDb' },
  seasonId: { kind: 'ultSeason', allowManual: true, manualHint: 'ID de la temporada en SportsApiPro.' },
  matchdayId: { kind: 'matchday' },
  matchdayRef: { kind: 'matchday' },
  gameMatchId: { kind: 'match', optional: true },
  sportId: { kind: 'sport', allowManual: true, manualHint: 'ID del deporte en SportsApiPro (deporte nuevo).' },
};

/** Fields that must have a value before the action runs. */
export const OPTIONAL_FIELDS = new Set<ActionField>(['gameMatchId', 'season', 'country', 'matchdayRef']);

const idOf = (value: any): number | null => {
  const id = Number(value?.id ?? value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const byText = (left: PickerOption, right: PickerOption) => left.label.localeCompare(right.label, 'es');

export function leagueOptions(leagues: any[], valueKey: 'dbId' | 'apiId'): PickerOption[] {
  return leagues
    .filter(league => idOf(league) !== null)
    .map(league => {
      const dbId = idOf(league);
      const apiId = Number(league.idEnApi) || null;
      return {
        value: (valueKey === 'dbId' ? dbId : apiId) as number,
        label: String(league.name ?? `Liga ${dbId}`),
        dbId, apiId,
        hint: league.country ?? '',
      };
    })
    .filter(option => option.value !== null)
    .sort(byText);
}

export function ultSeasonOptions(seasons: any[], leagues: any[], leagueDbId: number | null): PickerOption[] {
  const leagueNames = new Map(leagues.map(league => [idOf(league), String(league.name ?? '')]));
  return seasons
    .filter(season => leagueDbId === null || idOf(season.league) === leagueDbId)
    .map(season => {
      const leagueName = leagueNames.get(idOf(season.league)) ?? '';
      return {
        value: Number(season.idEnApi),
        label: `${season.desc ?? 'Temporada'}${leagueDbId === null && leagueName ? ` (${leagueName})` : ''}`,
        dbId: idOf(season), apiId: Number(season.idEnApi) || null,
        hint: leagueName,
      };
    })
    .sort(byText);
}

export function sportOptions(sports: any[]): PickerOption[] {
  return sports.map(sport => ({
    value: Number(sport.idEnApi),
    label: String(sport.descripcion ?? `Deporte ${sport.id}`),
    dbId: idOf(sport), apiId: Number(sport.idEnApi) || null,
  })).sort(byText);
}

const MATCHDAY_STATUS: Record<string, string> = {
  scheduled: 'programada', upcoming: 'próxima', in_progress: 'en juego', completed: 'cerrada', postponed: 'postergada', cancelled: 'cancelada',
};

/** Most recent season first, then by round, so the current dates are at the top. */
export function matchdayOptions(matchdays: any[], leagueDbId: number | null): PickerOption[] {
  if (leagueDbId === null) return [];
  return matchdays
    .filter(date => idOf(date.league) === leagueDbId)
    .sort((left, right) => String(right.season).localeCompare(String(left.season), undefined, { numeric: true })
      || Number(right.matchdayNumber) - Number(left.matchdayNumber))
    .map(date => {
      const start = date.startDate ? new Date(date.startDate) : null;
      const when = start && !Number.isNaN(start.getTime()) ? ` · ${start.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' })}` : '';
      const status = MATCHDAY_STATUS[String(date.status)] ?? String(date.status ?? '');
      return {
        value: idOf(date)!,
        label: `Temp. ${date.season} · Fecha ${date.matchdayNumber}${when}${status ? ` (${status})` : ''}`,
        dbId: idOf(date), apiId: null,
        hint: `${date.season} ${date.matchdayNumber}`,
      };
    });
}

export function matchOptions(matches: any[]): PickerOption[] {
  return [...matches]
    .sort((left, right) => new Date(left.startDateTime).getTime() - new Date(right.startDateTime).getTime())
    .map(match => {
      const start = match.startDateTime ? new Date(match.startDateTime) : null;
      const when = start && !Number.isNaN(start.getTime())
        ? ` · ${start.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : '';
      return {
        value: idOf(match)!,
        label: `${match.homeTeam ?? '?'} vs ${match.awayTeam ?? '?'}${when}`,
        dbId: idOf(match), apiId: match.externalApiId ?? null,
        hint: String(match.status ?? ''),
      };
    });
}
