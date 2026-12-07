import { CommonModule, Location } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatchdaySummary } from '../../modelos/matchday-summary.interface';
import { ApiService } from '../../servicios/api.service';

@Component({
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <main class="summary">
      <a routerLink="/inside-tournament" [queryParams]="{tournamentId}">Volver al torneo</a>
      <p role="status" *ngIf="loading">Cargando resumen…</p>
      <p role="alert" *ngIf="error">{{ error }}</p>
      <ng-container *ngIf="summary as date">
        <h1>{{ date.tournamentName }} · Fecha {{ date.round }}</h1>
        <button type="button" (click)="copyLink()">Copiar enlace para participantes</button>
        <button type="button" (click)="copyResults()">Copiar resumen</button>
        <p role="status" *ngIf="message">{{ message }}</p>
        <h2>Posiciones de la fecha</h2>
        <table>
          <thead><tr><th scope="col">Puesto</th><th scope="col">Participante</th><th scope="col">Puntos</th><th scope="col">Cambio en la general</th></tr></thead>
          <tbody><tr *ngFor="let row of date.ranking"><td>{{ row.rank }}</td><th scope="row">{{ row.name }}</th><td>{{ row.points }}</td><td>{{ movement(row.movement) }}</td></tr></tbody>
        </table>
        <h2>Pujas ganadas</h2>
        <p *ngIf="!date.winners.length">Sin adjudicaciones.</p>
        <ul><li *ngFor="let row of date.winners">{{ row.player }} · {{ row.winner }}</li></ul>
        <h2>Traspasos</h2>
        <p *ngIf="!date.transfers.length">Sin traspasos registrados en la fecha.</p>
        <ul><li *ngFor="let row of date.transfers">{{ row.player }} pasó de {{ row.from }} a {{ row.to }}</li></ul>
      </ng-container>
    </main>
  `,
  styles: [`
    .summary { max-inline-size: 52rem; margin: auto; padding: 1rem; }
    button { margin: 0 .5rem .5rem 0; }
    table { width: 100%; border-collapse: collapse; text-align: start; }
    th, td { text-align: start; padding: .5rem; border-bottom: 1px solid currentColor; }
  `],
})
export class MatchdaySummaryComponent implements OnInit {
  tournamentId = 0;
  summary: MatchdaySummary | null = null;
  loading = true;
  error = '';
  message = '';

  constructor(private route: ActivatedRoute, private api: ApiService, private location: Location) {}

  ngOnInit(): void {
    this.tournamentId = Number(this.route.snapshot.paramMap.get('tournamentId'));
    const matchdayId = Number(this.route.snapshot.paramMap.get('matchdayId'));
    this.api.matchdaySummary(this.tournamentId, matchdayId).subscribe({
      next: response => { this.summary = response.data; this.loading = false; },
      error: error => { this.error = error?.error?.message ?? 'No se pudo cargar el resumen.'; this.loading = false; },
    });
  }

  movement(value: number | null): string {
    return value === null ? 'Primera fecha' : value > 0 ? `Subió ${value}` : value < 0 ? `Bajó ${-value}` : 'Sin cambios';
  }

  copyLink(): void {
    void this.copy(new URL(this.location.prepareExternalUrl(this.location.path()), window.location.origin).href);
  }

  copyResults(): void {
    const date = this.summary;
    if (!date) return;
    const rows = date.ranking.map(row => `${row.rank}. ${row.name} · ${row.points} pts · ${this.movement(row.movement)}`);
    const winners = date.winners.map(row => `${row.player} · ${row.winner}`);
    const transfers = date.transfers.map(row => `${row.player} · ${row.from} → ${row.to}`);
    void this.copy([`${date.tournamentName} · Fecha ${date.round}`, ...rows, '', 'Pujas ganadas', ...winners, '', 'Traspasos', ...transfers].join('\n'));
  }

  private async copy(value: string) {
    try { await navigator.clipboard.writeText(value); this.message = 'Copiado.'; }
    catch { this.message = 'No se pudo copiar al portapapeles.'; }
  }
}
