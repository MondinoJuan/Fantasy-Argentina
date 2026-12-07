import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, NgZone, OnDestroy, OnInit, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ApiService } from '../../servicios/api.service';
import { AuthService } from '../../servicios/auth.service';

interface CatalogPlayer { id: number; name: string; position: string; teamId: number | null; teamName: string; price: number | null; search: string }
interface DraftParticipant {
  id: number; userId: number; username: string | null; ready: boolean; online: boolean; retired: boolean; picks: number;
  formations: Array<{ formation: string; missing: Record<string, number>; outOfPosition: number }>;
}
interface DraftState {
  tournamentId: number; mode: string; state: 'waiting' | 'drafting' | 'completed' | 'legacy'; creatorUserId: number | null;
  order: number[]; turn: { participantId: number; pickNumber: number; phase: 'serpentine' | 'recovery'; round: number } | null;
  turnDeadline: string | null; turnSeconds: number; serverNow: string; participants: DraftParticipant[];
  picks: Array<{ pickNumber: number; participantId: number; phase: string; skipped: boolean; realPlayerId: number | null }>;
}

const POSITION_LABEL: Record<string, string> = { goalkeeper: 'Arquero', defender: 'Defensor', midfielder: 'Mediocampista', forward: 'Delantero' };

/**
 * Draft room: lobby with "Listo" and the turn-based selection. Live state comes from a server-sent event
 * stream read with fetch (keeps the Authorization header). The open stream is this user's presence.
 */
@Component({
  selector: 'app-draft-room',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './draft-room.component.html',
  styleUrl: './draft-room.component.scss',
})
export class DraftRoomComponent implements OnInit, OnDestroy {
  @Input({ required: true }) tournamentId!: number;
  @Input() leagueId: number | null = null;
  @Input() isCreator = false;
  @Input() invitationCode = '';
  @Output() started = new EventEmitter<void>();
  @Output() finished = new EventEmitter<void>();
  @Output() retired = new EventEmitter<void>();

  state: DraftState | null = null;
  connected = false;
  error = '';
  busy = false;
  remainingSeconds = 0;
  retireStep = 0;

  catalog: CatalogPlayer[] = [];
  teams: Array<{ id: number; name: string }> = [];
  filters = { text: '', position: '', teamId: '', minPrice: null as number | null, maxPrice: null as number | null };
  /** Partial: an unknown provider position has no label and is shown as-is. */
  readonly positionLabel: Partial<Record<string, string>> = POSITION_LABEL;

  private readonly currentUserId = Number(localStorage.getItem('currentUserId'));
  private clockSkewMs = 0;
  private abort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private countdown: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;
  private playerById = new Map<number, CatalogPlayer>();

  constructor(private readonly api: ApiService, private readonly auth: AuthService, private readonly zone: NgZone) {}

  ngOnInit(): void {
    this.loadCatalog();
    this.connect();
    this.countdown = setInterval(() => this.tick(), 500);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.abort?.abort();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.countdown) clearInterval(this.countdown);
  }

  // ------------------------------------------------------------ data
  /** League, teams and players are downloaded once; searching and filtering happen in the browser. */
  private loadCatalog(): void {
    forkJoin({
      players: this.api.searchRealPlayers(this.tournamentId).pipe(catchError(() => of({ data: [] as any[] }))),
      teams: this.api.searchRealTeams(this.tournamentId).pipe(catchError(() => of({ data: [] as any[] }))),
      values: this.leagueId ? this.api.searchRealPlayerLeagueValuesByLeagueId(this.leagueId).pipe(catchError(() => of({ data: [] as any[] }))) : of({ data: [] as any[] }),
    }).subscribe(({ players, teams, values }: any) => {
      const teamName = new Map<number, string>((teams.data ?? []).map((team: any) => [Number(team.id), String(team.name ?? 'Sin equipo')]));
      const price = new Map<number, number | null>((values.data ?? []).map((row: any) => [Number(row.realPlayerId), row.translatedValue ?? null]));
      this.teams = [...teamName].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
      this.catalog = (players.data ?? []).filter((p: any) => p.active !== false).map((p: any) => {
        const teamId = Number(p.realTeam?.id ?? p.realTeam) || null;
        const name = String(p.name ?? `Jugador ${p.id}`);
        return { id: Number(p.id), name, position: String(p.position ?? ''), teamId, teamName: teamId ? teamName.get(teamId) ?? 'Sin equipo' : 'Sin equipo',
          price: price.get(Number(p.id)) ?? null, search: name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase() };
      });
      this.playerById = new Map(this.catalog.map(player => [player.id, player]));
    });
  }

  /** Reconnects automatically: a dropped connection never loses the participant's place in the order. */
  private async connect(): Promise<void> {
    if (this.destroyed) return;
    this.abort = new AbortController();
    try {
      const response = await fetch(this.api.draftStreamUrl(this.tournamentId), {
        headers: { Authorization: `Bearer ${this.auth.getToken() ?? ''}`, Accept: 'text/event-stream' },
        signal: this.abort.signal,
      });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      this.zone.run(() => { this.connected = true; this.error = ''; });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const event = /^event: (.*)$/m.exec(chunk)?.[1];
          const data = /^data: (.*)$/m.exec(chunk)?.[1];
          if (event === 'state' && data) this.zone.run(() => this.applyState(JSON.parse(data)));
        }
      }
    } catch (error: any) {
      if (this.destroyed || error?.name === 'AbortError') return;
    }
    this.zone.run(() => { this.connected = false; });
    if (!this.destroyed) this.reconnectTimer = setTimeout(() => this.connect(), 3_000);
  }

  private applyState(state: DraftState): void {
    const previous = this.state?.state;
    this.state = state;
    this.clockSkewMs = new Date(state.serverNow).getTime() - Date.now();
    this.tick();
    if (previous === 'waiting' && state.state === 'drafting') this.started.emit();
    if (state.state === 'completed' && previous !== 'completed') this.finished.emit();
  }

  private tick(): void {
    const deadline = this.state?.turnDeadline ? new Date(this.state.turnDeadline).getTime() : 0;
    this.remainingSeconds = deadline ? Math.max(0, Math.ceil((deadline - Date.now() - this.clockSkewMs) / 1000)) : 0;
  }

  // ------------------------------------------------------------ view helpers
  get me(): DraftParticipant | null {
    return this.state?.participants.find(p => p.userId === this.currentUserId && !p.retired) ?? null;
  }
  get activeParticipants(): DraftParticipant[] { return (this.state?.participants ?? []).filter(p => !p.retired); }
  get everyoneReady(): boolean { return this.activeParticipants.length > 0 && this.activeParticipants.every(p => p.ready && p.online); }
  get isMyTurn(): boolean { return !!this.me && this.state?.turn?.participantId === this.me.id && this.remainingSeconds > 0; }
  get turnOwner(): DraftParticipant | null { return this.state?.participants.find(p => p.id === this.state?.turn?.participantId) ?? null; }
  participantName(id: number): string { return this.state?.participants.find(p => p.id === id)?.username ?? `Participante ${id}`; }

  get orderedParticipants(): DraftParticipant[] {
    const order = this.state?.order ?? [];
    return order.map(id => this.state!.participants.find(p => p.id === id)).filter((p): p is DraftParticipant => !!p);
  }

  private get pickedIds(): Set<number> {
    return new Set((this.state?.picks ?? []).map(pick => pick.realPlayerId).filter((id): id is number => id !== null));
  }

  /** Players already chosen never appear to anybody. At most 60 results to keep the list fast. */
  get results(): CatalogPlayer[] {
    const picked = this.pickedIds;
    const text = this.filters.text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
    const team = this.filters.teamId ? Number(this.filters.teamId) : null;
    return this.catalog.filter(player => !picked.has(player.id)
      && (!text || player.search.includes(text))
      && (!this.filters.position || player.position === this.filters.position)
      && (team === null || player.teamId === team)
      && (this.filters.minPrice == null || (player.price ?? 0) >= this.filters.minPrice)
      && (this.filters.maxPrice == null || (player.price ?? 0) <= this.filters.maxPrice))
      .sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
      .slice(0, 60);
  }

  picksOf(participantId: number): CatalogPlayer[] {
    return (this.state?.picks ?? []).filter(pick => pick.participantId === participantId && pick.realPlayerId !== null)
      .map(pick => this.playerById.get(pick.realPlayerId!) ?? { id: pick.realPlayerId!, name: `Jugador ${pick.realPlayerId}`, position: '', teamId: null, teamName: '', price: null, search: '' });
  }

  missingText(missing: Record<string, number>): string {
    const parts = Object.entries(missing).filter(([, count]) => count > 0).map(([position, count]) => `${count} ${POSITION_LABEL[position] ?? position}`);
    return parts.length ? `faltan ${parts.join(', ')}` : 'completa';
  }

  // ------------------------------------------------------------ actions
  toggleReady(): void {
    if (!this.me || this.busy) return;
    this.run(this.api.setDraftReady(this.tournamentId, !this.me.ready));
  }

  startDraft(): void {
    if (!this.isCreator || !this.everyoneReady || this.busy) return;
    this.run(this.api.startTournament(this.tournamentId));
  }

  pick(player: CatalogPlayer): void {
    if (!this.isMyTurn || this.busy) return;
    this.run(this.api.draftPick(this.tournamentId, player.id));
  }

  /** Retiring during the draft needs two explicit confirmations. */
  confirmRetire(): void {
    if (this.retireStep < 2) { this.retireStep++; return; }
    this.busy = true;
    this.api.leaveParticipantTournament({ userId: this.currentUserId, tournamentId: this.tournamentId }).subscribe({
      next: () => { this.busy = false; this.retired.emit(); },
      error: error => { this.busy = false; this.error = error?.error?.message ?? 'No se pudo completar el retiro.'; },
    });
  }

  private run(request: ReturnType<ApiService['setDraftReady']> | ReturnType<ApiService['startTournament']>): void {
    this.busy = true; this.error = '';
    request.subscribe({
      next: () => { this.busy = false; },
      error: error => { this.busy = false; this.error = error?.error?.message ?? 'No se pudo completar la acción.'; },
    });
  }
}
