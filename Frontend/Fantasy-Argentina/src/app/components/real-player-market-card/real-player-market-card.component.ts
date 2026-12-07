import { CommonModule } from '@angular/common';
import { AccessibleDialogDirective } from '../accessible-dialog.directive';
import { Component, Input, Output, EventEmitter, OnChanges, OnInit, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin } from 'rxjs';
import { switchMap, map } from 'rxjs/operators';
import { ApiService } from '../../servicios/api.service';

export interface ResolvedMarketPlayer {
  dependantPlayerId: number;
  realPlayerId: number;
  marketId: number;
  name: string;
  position: string;
  teamName: string;
  totalScore: number;
  totalBids: number;
  translatedValue: number | null;
}

@Component({
  selector: 'app-real-player-market-card',
  standalone: true,
  imports: [CommonModule, FormsModule, AccessibleDialogDirective],
  templateUrl: './real-player-market-card.component.html',
  styleUrl: './real-player-market-card.component.scss',
})
export class RealPlayerMarketCardComponent implements OnInit, OnChanges {
  @Input() dependantPlayerId!: number;
  @Input() marketId!: number;
  @Input() tournamentId!: number;
  @Input() leagueId: number | null = null;
  @Input() participantId!: number;
  @Input() availableMoney = 0;
  @Input() bidDeadline: number | null = null;
  @Input() serverClockSkewMs = 0;
  @Input() dependantPlayersById: Record<number, any> = {};
  @Input() realPlayersById: Record<number, any> = {};
  @Input() realTeamNameById: Record<number, string> = {};
  @Input() performancesByRealPlayerId: Record<number, number> = {};
  @Input() bidsByRealPlayerId: Record<number, any[]> = {};
  @Input() translatedValuesByRealPlayerId: Record<number, number | null> = {};
  @Output() bidSaved = new EventEmitter<void>();

  player: ResolvedMarketPlayer | null = null;
  isLoading = true;
  hasError = false;

  showBidModal = false;
  bidAmount = 0;
  bidError = '';
  existingBidForSelectedPlayer: any = null;
  isSubmitting = false;

  private _pendingRealPlayerId = 0;
  private _pendingRealPlayer: any = null;

  constructor(private readonly apiService: ApiService) {}

  get isBidWindowOpen(): boolean {
    return this.bidDeadline !== null && this.bidDeadline > Date.now() + this.serverClockSkewMs;
  }

  private bidsForMarket(bids: any[]): any[] {
    return bids.filter(bid => this.extractId(bid.matchdayMarket) === this.marketId);
  }

  ngOnInit(): void {
    this.resolvePlayer();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (
      changes['dependantPlayerId']
      || changes['leagueId']
      || changes['dependantPlayersById']
      || changes['realPlayersById']
      || changes['performancesByRealPlayerId']
      || changes['bidsByRealPlayerId']
      || changes['translatedValuesByRealPlayerId']
    ) {
      this.resolvePlayer();
    }
  }


  onBidClick(): void {
    this.bidAmount = Math.ceil(Number(this.player?.translatedValue ?? 0));
    this.bidError = '';
    this.existingBidForSelectedPlayer = null;
    this.showBidModal = true;

    if (!this.tournamentId || !this.participantId || !this.player?.realPlayerId) return;

    const prefetchedBids = this.bidsForMarket(this.bidsByRealPlayerId[this.player.realPlayerId] ?? []);
    if (prefetchedBids.length > 0) {
      const participantBid = prefetchedBids.find((bid: any) => this.extractId(bid.participant) === this.participantId);
      if (participantBid) {
        this.existingBidForSelectedPlayer = participantBid;
        this.bidAmount = Number(participantBid?.offeredAmount ?? 100);
      }
      return;
    }

    this.apiService.searchBidsByTournamentAndRealPlayer(this.tournamentId, this.player.realPlayerId).subscribe({
      next: (response) => {
        const participantBid = this.bidsForMarket(response?.data ?? []).find(bid => this.extractId(bid.participant) === this.participantId);
        if (participantBid) {
          this.existingBidForSelectedPlayer = participantBid;
          this.bidAmount = Number(participantBid?.offeredAmount ?? 100);
        }
      },
      error: () => {
        this.existingBidForSelectedPlayer = null;
      },
    });
  }

  closeBidModal(): void {
    if (this.isSubmitting) return;
    this.showBidModal = false;
    this.bidAmount = 0;
    this.bidError = '';
    this.existingBidForSelectedPlayer = null;
  }

  submitBid(): void {
    if (this.isSubmitting) return;
    if (!this.player?.realPlayerId || !this.participantId) {
      this.bidError = 'No se pudo identificar el jugador para ofertar.';
      return;
    }
    if (!this.isBidWindowOpen) {
      this.bidError = 'Terminó el plazo para ofertar.';
      return;
    }

    const amount = Number(this.bidAmount);
    const previousAmount = Number(this.existingBidForSelectedPlayer?.offeredAmount ?? 0);
    const requiredIncrement = amount - previousAmount;
    if (this.player.translatedValue === null) {
      this.bidError = 'La cotización del jugador todavía no está disponible.';
      return;
    }
    const translatedValue = Math.ceil(this.player.translatedValue);

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      this.bidError = 'Ingresá un monto válido.';
      return;
    }

    if (amount !== 0 && amount < translatedValue) {
      this.bidError = `La oferta debe ser 0 o al menos $${translatedValue}.`;
      return;
    }

    if (requiredIncrement > Number(this.availableMoney)) {
      this.bidError = 'El monto supera tu dinero disponible.';
      return;
    }

    const existingBidId = this.extractId(this.existingBidForSelectedPlayer);

    const request$ = existingBidId
      ? this.apiService.patchBid({
          id: existingBidId,
          offeredAmount: amount,
          bidDate: new Date(),
          status: 'active',
        })
      : this.apiService.postBid({
          matchdayMarket: this.marketId,
          participant: this.participantId,
          tournament: Number(this.tournamentId),
          realPlayer: this.player.realPlayerId,
          offeredAmount: amount,
          status: 'active',
          bidDate: new Date(),
        });

    this.isSubmitting = true;
    request$.subscribe({
      next: () => {
        this.isSubmitting = false;
        this.closeBidModal();
        this.bidSaved.emit();
        this.resolvePlayer();
      },
      error: (error) => {
        this.isSubmitting = false;
        this.bidError = error?.error?.message ?? 'No se pudo registrar la oferta.';
      },
    });
  }

  cancelBid(): void {
    const id = this.extractId(this.existingBidForSelectedPlayer);
    if (!id || this.isSubmitting) return;
    this.isSubmitting = true;
    this.apiService.removeBid(id).subscribe({
      next: () => { this.isSubmitting = false; this.closeBidModal(); this.bidSaved.emit(); },
      error: error => { this.isSubmitting = false; this.bidError = error?.error?.message ?? 'No se pudo cancelar la puja.'; },
    });
  }

  private resolvePlayer(): void {
    this.isLoading = true;
    this.hasError = false;

    const dependant = this.dependantPlayersById[this.dependantPlayerId];
    const realPlayerIdFromCache = this.extractDependantRealPlayerId(dependant);
    const cachedRealPlayer = realPlayerIdFromCache ? this.realPlayersById[realPlayerIdFromCache] : null;

    if (dependant && cachedRealPlayer) {
      const leagueId = Number(this.leagueId ?? 0);
      const applyPlayer = () => {
          const realPlayerId = this.extractId(cachedRealPlayer) ?? realPlayerIdFromCache ?? 0;
          const realTeamId = Number(
            cachedRealPlayer?.realTeamId ??
            cachedRealPlayer?.real_team_id ??
            this.extractId(cachedRealPlayer?.realTeam)
          );

          const translatedValue = this.resolveTranslatedValue(realPlayerId, leagueId);

          this.player = {
            dependantPlayerId: this.dependantPlayerId,
            realPlayerId,
            marketId: this.marketId,
            name: cachedRealPlayer?.name ?? `Jugador ${realPlayerId}`,
            position: this.normalizePosition(cachedRealPlayer?.position),
            teamName: this.realTeamNameById[realTeamId] ?? 'Sin equipo',
            totalScore: Number(this.performancesByRealPlayerId[realPlayerId] ?? 0),
            totalBids: this.bidsForMarket(this.bidsByRealPlayerId[realPlayerId] ?? []).filter(bid => bid.status === 'active').length,
            translatedValue,
          };
          this.isLoading = false;
      };
      applyPlayer();
      return;
    }

    // For non-cached case
    const leagueId = Number(this.leagueId ?? 0);
    if (!Number.isFinite(leagueId) || leagueId <= 0) {
      this.hasError = true;
      this.isLoading = false;
      return;
    }

    this.apiService.searchDependantPlayerById(this.dependantPlayerId).pipe(
      map((dependantRes: any) => ({
        dependant: dependantRes?.data ?? dependantRes,
        leagueId,
      })),
      switchMap(({ dependant, leagueId }) => {
        const realPlayerId = Number(this.extractDependantRealPlayerId(dependant));
        if (!realPlayerId) throw new Error('real_player_id no encontrado en dependantPlayer');

        this._pendingRealPlayerId = realPlayerId;
        return this.apiService.searchRealPlayerById(realPlayerId).pipe(
          map((realPlayerRes: any) => ({
            realPlayer: realPlayerRes?.data ?? realPlayerRes,
            leagueId
          }))
        );
      }),
      switchMap(({ realPlayer, leagueId }) => {
        this._pendingRealPlayer = realPlayer;

        const realTeamId = Number(
          realPlayer?.realTeamId ??
          realPlayer?.real_team_id ??
          this.extractId(realPlayer?.realTeam)
        );

        if (!realTeamId) throw new Error('real_team_id no encontrado en realPlayer');

        return this.apiService.searchRealTeamById(realTeamId).pipe(
          map((realTeamRes: any) => ({
            realTeam: realTeamRes?.data ?? realTeamRes,
            leagueId
          }))
        );
      }),
      switchMap(({ realTeam, leagueId }) => {
        const realPlayerId = this._pendingRealPlayerId;
        return forkJoin({
          // Only this player's ratings (the full table was downloaded once per card before).
          performances: this.apiService.searchPlayerPerformances({ realPlayerId }),
          bidsInfo: this.apiService.searchBidsByTournamentAndRealPlayer(this.tournamentId, realPlayerId),
        }).pipe(
          map(({ performances, bidsInfo }) => ({
            realTeam,
            leagueId,
            performances: performances?.data ?? [],
            bidsInfo
          }))
        );
      })
    ).subscribe({
      next: ({ realTeam, performances, bidsInfo, leagueId }) => {
        const teamName = realTeam?.name ?? 'Sin equipo';
        const realPlayer = this._pendingRealPlayer;
        const realPlayerId = this._pendingRealPlayerId;

        const translatedValue = this.resolveTranslatedValue(realPlayerId, leagueId);
        const totalScore = this.getTotalPoints(realPlayerId, performances);

        this.player = {
          dependantPlayerId: this.dependantPlayerId,
          realPlayerId,
          marketId: this.marketId,
          name: realPlayer?.name ?? `Jugador ${realPlayerId}`,
          position: this.normalizePosition(realPlayer?.position),
          teamName,
          totalScore,
          totalBids: this.bidsForMarket(bidsInfo?.data ?? []).filter(bid => bid.status === 'active').length,
          translatedValue,
        };
        this.isLoading = false;
      },
      error: () => {
        this.hasError = true;
        this.isLoading = false;
      },
    });
  }

  isBidInvalid(): boolean {
    if (!this.player || !this.isBidWindowOpen) return true;

    const amount = Number(this.bidAmount);
    if (this.player.translatedValue === null) return true;
    const translatedValue = Math.ceil(this.player.translatedValue);
    const previousAmount = Number(this.existingBidForSelectedPlayer?.offeredAmount ?? 0);
    const requiredIncrement = amount - previousAmount;

    if (this.isSubmitting || !Number.isSafeInteger(amount) || amount <= 0) return true;
    if (amount !== 0 && amount < translatedValue) return true;
    if (requiredIncrement > Number(this.availableMoney)) return true;

    return false;
  }

  private getTotalPoints(realPlayerId: number, performances: any[]): number {
    const playerPerformances = performances.filter((perf: any) => {
      const perfRealPlayerId = Number(
        perf?.realPlayerId ??
        perf?.real_player_id ??
        this.extractId(perf?.realPlayer),
      );
      return perfRealPlayerId === realPlayerId;
    });

    return playerPerformances.reduce((sum: number, perf: any) => {
      return sum + Number(perf?.pointsObtained ?? perf?.points_obtained ?? 0);
    }, 0);
  }

  private normalizePosition(positionRaw: unknown): string {
    const position = String(positionRaw ?? '').toLowerCase();
    if (position.includes('goal')) return 'goalkeeper';
    if (position.includes('def')) return 'defender';
    if (position.includes('mid')) return 'midfielder';
    if (position.includes('for') || position.includes('att') || position.includes('strik')) return 'forward';
    return 'midfielder';
  }

  private resolveTranslatedValue(realPlayerId: number, leagueId: number): number | null {
    if (!Number.isFinite(leagueId) || leagueId <= 0) return null;
    const translated = this.translatedValuesByRealPlayerId[realPlayerId];
    return typeof translated === 'number' && Number.isFinite(translated) ? translated : null;
  }

  private extractDependantRealPlayerId(dependant: any): number | null {
    return this.extractId(
      dependant?.realPlayer
      ?? dependant?.real_player
      ?? dependant?.realPlayerId
      ?? dependant?.real_player_id
    );
  }

  private extractId(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number.parseInt(value.trim(), 10);
      return Number.isFinite(parsed) ? parsed : null;
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (record['id'] !== undefined) return this.extractId(record['id']);
      if (record['realPlayerId'] !== undefined) return this.extractId(record['realPlayerId']);
      if (record['real_player_id'] !== undefined) return this.extractId(record['real_player_id']);
      if (record['dependantPlayerId'] !== undefined) return this.extractId(record['dependantPlayerId']);
      if (record['dependant_player_id'] !== undefined) return this.extractId(record['dependant_player_id']);
    }
    return null;
  }
}
