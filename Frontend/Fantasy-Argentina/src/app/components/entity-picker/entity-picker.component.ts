import { CommonModule } from '@angular/common';
import {
  Component, ElementRef, EventEmitter, HostListener, Input, OnChanges, Output, SimpleChanges, ViewChild, forwardRef,
} from '@angular/core';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';

/** One persisted record: shown by its name/description, with its database id and its SportsApiPro id. */
export interface PickerOption {
  /** Value written to the form control (the database id or the API id, depending on the field). */
  value: number | string;
  label: string;
  dbId: number | null;
  apiId: number | string | null;
  /** Extra text that also matches the search (country, season, teams...). */
  hint?: string;
}

let nextPickerId = 0;

/**
 * Dropdown that always opens downwards inside its field. Closed, it shows the chosen record's name;
 * open, it lists every record with its database id and API id, with a search box on top.
 */
@Component({
  selector: 'app-entity-picker',
  standalone: true,
  imports: [CommonModule, FormsModule],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => EntityPickerComponent), multi: true }],
  template: `
    <div class="picker" [class.open]="open">
      <!-- Manual entry: the record is not persisted yet. -->
      <div *ngIf="manual" class="manual-row">
        <input #manualInput type="number" min="1" step="1" [id]="id" [ngModel]="value" (ngModelChange)="onManual($event)"
          [disabled]="disabled" [attr.aria-label]="(label || 'ID') + ' (ID manual)'" [placeholder]="manualHint">
        <button *ngIf="options.length" type="button" class="back" (click)="leaveManual()" [disabled]="disabled">Ver lista</button>
      </div>

      <ng-container *ngIf="!manual">
        <button #trigger type="button" class="trigger" [id]="id" (click)="toggle()" (keydown)="onTriggerKey($event)"
          [disabled]="disabled" aria-haspopup="listbox" [attr.aria-expanded]="open" [attr.aria-controls]="id + '-list'"
          [attr.aria-label]="label ? label + ': ' + (selected?.label || placeholderText) : null">
          <span class="trigger-text" [class.placeholder]="!selected">
            <span class="name">{{ selected?.label || placeholderText }}</span>
            <span *ngIf="selected" class="ids">BdD #{{ selected.dbId ?? '—' }} · API #{{ selected.apiId ?? '—' }}</span>
          </span>
          <span class="chevron" aria-hidden="true">▾</span>
        </button>

        <div *ngIf="open" class="panel">
          <input #search *ngIf="options.length > searchThreshold" class="search" type="search" [(ngModel)]="query"
            (ngModelChange)="onQuery()" (keydown)="onListKey($event)" autocomplete="off"
            [attr.aria-label]="'Buscar ' + (label || 'registro')" placeholder="Buscar por nombre o ID"
            [attr.aria-controls]="id + '-list'" [attr.aria-activedescendant]="activeId">
          <ul class="list" role="listbox" [id]="id + '-list'" [attr.aria-label]="label || null" tabindex="-1" (keydown)="onListKey($event)" #list>
            <li *ngIf="allowEmpty" role="option" class="option empty-option" [id]="id + '-opt-empty'"
              [class.active]="activeIndex === -1" [attr.aria-selected]="value === null"
              (mousedown)="$event.preventDefault()" (click)="choose(null)">{{ placeholder }}</li>
            <li *ngFor="let option of visibleOptions; let i = index; trackBy: trackOption" role="option" class="option"
              [id]="id + '-opt-' + i" [class.active]="i === activeIndex" [class.selected]="isSelected(option)"
              [attr.aria-selected]="isSelected(option)" (mousedown)="$event.preventDefault()" (click)="choose(option)"
              (mouseenter)="activeIndex = i">
              <span class="name">{{ option.label }}</span>
              <span class="ids">BdD #{{ option.dbId ?? '—' }} · API #{{ option.apiId ?? '—' }}</span>
            </li>
            <li *ngIf="!visibleOptions.length" class="status" role="presentation">
              {{ loading ? 'Cargando…' : (query ? 'Sin coincidencias' : emptyText) }}
            </li>
          </ul>
          <button *ngIf="allowManual" type="button" class="manual-entry" (mousedown)="$event.preventDefault()" (click)="enterManual()">
            No está en la lista: ingresar ID manualmente
          </button>
        </div>
      </ng-container>
    </div>
  `,
  styles: [`
    :host { display: block; position: relative; }
    .picker { position: relative; }
    .trigger, .manual-row input {
      width: 100%; box-sizing: border-box; border: 1px solid var(--border); background: var(--input-bg);
      border-radius: 10px; color: var(--text-1); padding: 0.5rem 0.7rem; font: inherit; text-align: left;
    }
    .trigger { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; cursor: pointer; min-height: 2.6rem; font-weight: 500; }
    .trigger:disabled { opacity: 0.6; cursor: not-allowed; }
    .open .trigger { border-color: var(--accent); border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
    .trigger-text { display: grid; gap: 0.05rem; min-width: 0; }
    .trigger-text .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .placeholder .name { color: var(--text-2); }
    .ids { font-size: 0.78rem; color: var(--text-2); font-weight: 500; }
    .chevron { color: var(--text-2); transition: transform 0.15s ease; }
    .open .chevron { transform: rotate(180deg); }

    /* Always below the field, overlaying the rest of the form. */
    .panel {
      position: absolute; top: 100%; left: 0; right: 0; z-index: 40;
      background: var(--card); border: 1px solid var(--accent); border-top: 0;
      border-radius: 0 0 10px 10px; box-shadow: var(--shadow); padding: 0.4rem;
    }
    .search {
      width: 100%; box-sizing: border-box; margin-bottom: 0.35rem; border: 1px solid var(--border);
      background: var(--input-bg); border-radius: 8px; color: var(--text-1); padding: 0.4rem 0.6rem; font: inherit;
    }
    .list { list-style: none; margin: 0; padding: 0; max-height: 15rem; overflow-y: auto; outline: none; }
    .option { display: grid; gap: 0.05rem; padding: 0.4rem 0.55rem; border-radius: 8px; cursor: pointer; font-weight: 600; }
    .option.active { background: var(--surface-3); }
    .option.selected { box-shadow: inset 3px 0 0 var(--accent); }
    .empty-option { color: var(--text-2); font-weight: 500; }
    .status { padding: 0.5rem 0.55rem; color: var(--text-2); }
    .manual-entry {
      width: 100%; margin-top: 0.3rem; padding: 0.45rem 0.55rem; border: 0; border-top: 1px solid var(--border);
      background: none; color: var(--accent); font: inherit; font-weight: 700; text-align: left; cursor: pointer; border-radius: 0;
    }
    .manual-row { display: flex; gap: 0.4rem; }
    .back {
      flex: none; border: 1px solid var(--border); background: var(--surface-3); color: var(--text-1);
      border-radius: 10px; padding: 0 0.7rem; font: inherit; font-weight: 700; cursor: pointer;
    }
  `],
})
export class EntityPickerComponent implements ControlValueAccessor, OnChanges {
  @Input() options: PickerOption[] = [];
  @Input() label = '';
  @Input() placeholder = 'Elegí una opción';
  @Input() emptyText = 'No hay registros persistidos';
  @Input() loading = false;
  @Input() allowManual = false;
  /** Start in manual mode (e.g. registering something that is not persisted yet). */
  @Input() startManual = false;
  /** Lets the user clear the choice (optional fields). */
  @Input() allowEmpty = false;
  @Input() manualHint = 'Ingresá el ID';
  @Input() searchThreshold = 6;
  @Output() picked = new EventEmitter<PickerOption | null>();

  @ViewChild('trigger') private trigger?: ElementRef<HTMLButtonElement>;
  @ViewChild('search') private searchInput?: ElementRef<HTMLInputElement>;
  @ViewChild('list') private listElement?: ElementRef<HTMLUListElement>;
  @ViewChild('manualInput') private manualInput?: ElementRef<HTMLInputElement>;

  readonly id = `entity-picker-${++nextPickerId}`;
  value: number | string | null = null;
  query = '';
  open = false;
  manual = false;
  disabled = false;
  activeIndex = -1;
  visibleOptions: PickerOption[] = [];
  private manualTouched = false;
  private onChange: (value: number | string | null) => void = () => {};
  private onTouched: () => void = () => {};

  constructor(private readonly host: ElementRef<HTMLElement>) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['startManual'] && !this.manualTouched) this.manual = this.startManual;
    if (changes['options']) {
      this.filter();
      if (this.manual && !this.manualTouched && this.findOption(this.value)) this.manual = false;
      this.keepUnknownValueVisible();
    }
  }

  get selected(): PickerOption | null { return this.findOption(this.value); }
  get placeholderText(): string {
    if (this.loading) return 'Cargando…';
    return this.options.length ? this.placeholder : this.emptyText;
  }
  get activeId(): string | null {
    if (this.activeIndex >= 0 && this.activeIndex < this.visibleOptions.length) return `${this.id}-opt-${this.activeIndex}`;
    return this.allowEmpty && this.activeIndex === -1 ? `${this.id}-opt-empty` : null;
  }

  isSelected(option: PickerOption): boolean { return this.value !== null && String(option.value) === String(this.value); }
  trackOption = (_: number, option: PickerOption) => String(option.value);

  toggle(): void { this.open ? this.close() : this.openPanel(); }

  openPanel(): void {
    if (this.disabled) return;
    this.open = true;
    this.query = '';
    this.filter();
    const index = this.visibleOptions.findIndex(option => this.isSelected(option));
    this.activeIndex = index >= 0 ? index : (this.allowEmpty ? -1 : 0);
    // Focus the search box (or the list) once the panel is rendered, then show the chosen option.
    setTimeout(() => {
      (this.searchInput?.nativeElement ?? this.listElement?.nativeElement)?.focus();
      this.scrollActiveIntoView();
    });
  }

  close(returnFocus = false): void {
    if (!this.open) return;
    this.open = false;
    this.onTouched();
    if (returnFocus) setTimeout(() => this.trigger?.nativeElement.focus());
  }

  choose(option: PickerOption | null): void {
    this.setValue(option ? option.value : null);
    this.picked.emit(option);
    this.close(true);
  }

  enterManual(): void {
    this.manual = true;
    this.manualTouched = true;
    this.open = false;
    setTimeout(() => this.manualInput?.nativeElement.focus());
  }

  leaveManual(): void {
    this.manual = false;
    this.manualTouched = true;
    if (!this.selected) { this.setValue(null); this.picked.emit(null); }
    setTimeout(() => this.trigger?.nativeElement.focus());
  }

  onManual(raw: unknown): void {
    const parsed = Number(raw);
    this.setValue(raw === null || raw === '' || !Number.isFinite(parsed) ? null : parsed);
    this.picked.emit(this.selected);
  }

  onQuery(): void {
    this.filter();
    this.activeIndex = this.visibleOptions.length ? 0 : -1;
  }

  onTriggerKey(event: KeyboardEvent): void {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key) && !this.open) {
      event.preventDefault();
      this.openPanel();
    }
  }

  onListKey(event: KeyboardEvent): void {
    const last = this.visibleOptions.length - 1;
    const first = this.allowEmpty ? -1 : 0;
    if (event.key === 'ArrowDown') { event.preventDefault(); this.activeIndex = Math.min(last, this.activeIndex + 1); this.scrollActiveIntoView(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); this.activeIndex = Math.max(first, this.activeIndex - 1); this.scrollActiveIntoView(); }
    else if (event.key === 'Home') { event.preventDefault(); this.activeIndex = first; this.scrollActiveIntoView(); }
    else if (event.key === 'End') { event.preventDefault(); this.activeIndex = last; this.scrollActiveIntoView(); }
    else if (event.key === 'Enter') {
      event.preventDefault();
      if (this.activeIndex === -1 && this.allowEmpty) this.choose(null);
      else if (this.visibleOptions[this.activeIndex]) this.choose(this.visibleOptions[this.activeIndex]);
    } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(true); }
    else if (event.key === 'Tab') this.close();
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent): void {
    if (this.open && !this.host.nativeElement.contains(event.target as Node)) this.close();
  }

  writeValue(value: number | string | null): void {
    this.value = value === undefined || value === '' ? null : value;
    this.keepUnknownValueVisible();
  }
  registerOnChange(fn: (value: number | string | null) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  setDisabledState(disabled: boolean): void { this.disabled = disabled; if (disabled) this.open = false; }

  /** A value that is not among the persisted records (typed earlier) stays visible as a manual id. */
  private keepUnknownValueVisible(): void {
    if (!this.manual && this.allowManual && this.value !== null && !this.loading && this.options.length && !this.findOption(this.value)) {
      this.manual = true;
    }
  }

  private setValue(value: number | string | null): void {
    this.value = value;
    this.onChange(value);
    this.onTouched();
  }

  private findOption(value: number | string | null): PickerOption | null {
    if (value === null) return null;
    return this.options.find(option => String(option.value) === String(value)) ?? null;
  }

  private filter(): void {
    const term = this.query.trim().toLocaleLowerCase();
    this.visibleOptions = !term ? this.options : this.options.filter(option =>
      [option.label, option.hint, option.dbId, option.apiId].some(part => part !== null && part !== undefined
        && String(part).toLocaleLowerCase().includes(term)));
  }

  private scrollActiveIntoView(): void {
    const id = this.activeId;
    if (id) setTimeout(() => this.host.nativeElement.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'nearest' }));
  }
}
