import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, input, signal, untracked, viewChild } from '@angular/core';

import type { Column, SheetWithRows } from '@core/models';
import { alignsRight, columnLabel } from '@shared/sheet/columns';
import { Icon } from '@shared/ui/icon';
import { Pager, pageSlice, savedPageSize } from '@shared/ui/pager';
import { type ApplicationLine, type ApplicationPivot, gapsOf, isGap, shownOrder } from './application-view';

/**
 * A table of applications with the applications on top: a line for each plot, a group of columns for each application (1st
 * Application, 2nd…) and under it what was done (disease, date, chemical, dose). Read only; the table's own rows are unchanged.
 * An application folds to one column (its date) so ten of them can be looked over at once. With the page's Missing data on, it is
 * given only the plots missing something, and each empty cell says so, as in the table seen row by row.
 */
@Component({
  selector: 'app-application-table',
  imports: [Icon, Pager],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (pivot(); as view) {
      <div class="table-card scroller" (scroll)="measure()">
        <table class="data-table is-zebra" [style.--plot-w.px]="plotWidth()">
          <thead>
            <tr class="boxes">
              <th class="plot" #plotHead rowspan="2">{{ view.layout.plot.name === 'Zone' ? 'Zone plot' : view.layout.plot.name }}</th>
              @for (round of view.rounds; track round) {
                <th class="group edge" [attr.colspan]="shownFields(round).length">
                  <button type="button" class="fold" [attr.aria-expanded]="!folded().has(round)" [title]="folded().has(round) ? 'Open ' + round : 'Fold ' + round + ' to its ' + label(first()) + ' column'" (click)="toggle(round)">
                    <app-icon [name]="folded().has(round) ? 'circle-plus' : 'circle-minus'" [size]="14" />
                    <span class="fold-label">{{ round }}</span>
                  </button>
                </th>
              }
            </tr>
            <tr>
              @for (round of view.rounds; track round) {
                @for (field of shownFields(round); track field.key; let i = $index) {
                  <th [class.num]="right(field)" [class.edge]="i === 0">
                    {{ label(field) }}
                    @if (gapCount(round, field.key); as count) {
                      <span class="gap-line"><span class="gap-count" [title]="'Nothing entered on ' + count + ' plot' + (count === 1 ? '' : 's') + ' in the ' + round">{{ count.toLocaleString('en') }} missing</span></span>
                    } @else if (missing()) {
                      <!-- Nothing missing here: an empty line all the same, so this name sits level with the ones that have a count. -->
                      <span class="gap-line" aria-hidden="true"><span class="gap-blank">&nbsp;</span></span>
                    }
                  </th>
                }
              }
            </tr>
          </thead>
          <tbody>
            @for (line of shown(); track line.plot) {
              <tr>
                <!-- Plain, as every other table's first column: the plot's zone is named on hover. -->
                <td class="plot" [title]="zoneOf(line.plot)?.name ? line.plot + ' · ' + zoneOf(line.plot)!.name : line.plot">{{ line.plot }}</td>
                @for (round of view.rounds; track round) {
                  @for (field of shownFields(round); track field.key; let i = $index) {
                    @if (gap(line, round, field)) {
                      <td class="is-gap" [class.num]="right(field)" [class.edge]="i === 0" title="Nothing entered"><span class="gap">Missing</span></td>
                    } @else if (hiddenGaps(line, round); as hidden) {
                      <!-- Folded, and something under it missing: marked, and named on hover. -->
                      <td class="is-gap" [class.num]="right(field)" [class.edge]="i === 0" [title]="hidden">{{ line.done.get(round)?.[field.key] ?? '' }}</td>
                    } @else {
                      <!-- Plain text, the status too, as in the table seen row by row. -->
                      <td [class.num]="right(field)" [class.edge]="i === 0" [title]="line.done.get(round)?.[field.key] ?? ''">{{ line.done.get(round)?.[field.key] ?? '' }}</td>
                    }
                  }
                }
              </tr>
            }
          </tbody>
        </table>
        @if (!view.lines.length) {
          <p class="none">{{ emptyText() }}</p>
        }
      </div>
      @if (view.unplaced) {
        <!-- Rows the table has no plot for are on no line: said once, quietly. -->
        <p class="unplaced">{{ view.unplaced.toLocaleString('en') }} {{ view.unplaced === 1 ? 'row has' : 'rows have' }} no {{ view.layout.plot.name.toLowerCase() }} and {{ view.unplaced === 1 ? 'is' : 'are' }} not shown here</p>
      }
      <app-pager [always]="true" [total]="view.lines.length" [(page)]="page" [(size)]="pageSize" />
    }
  `,
  styles: `
    :host { display: block; }
    .unplaced { margin: 0; padding: 10px 20px 0; font-size: 0.8125rem; color: var(--text-muted); }
    .scroller { background: transparent; overflow-x: auto; }
    .data-table { width: max-content; min-width: 100%; }
    .data-table thead tr:last-child th { min-width: 110px; }
    .data-table thead th { position: sticky; background: var(--surface-solid); z-index: 1; }
    .data-table tr.boxes:nth-child(1) th { top: 0; }
    .data-table th.group { color: var(--text); font-weight: 600; }
    /* pre: an application written as several rows, with no list to make of them, has a line for each under every field. A
       list (Fish, Urea, DAP…) that runs past the cell is cut short, and whole on hover. */
    .data-table td { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
    .data-table .edge { border-left: var(--hairline) solid var(--border); }
    /* The plot stays in view while the applications scroll past. */
    .data-table th.plot, .data-table td.plot { position: sticky; left: 0; z-index: 2; font-weight: 600; min-width: 90px; }
    .data-table th.plot { background: var(--surface-solid); }
    /* Its name stays on top of the applications' names as they scroll under it (they are sticky too, and come later). */
    .data-table thead th.plot { z-index: 3; }
    /* An application's name stays at the left of what is in view, just past the plot, while its columns scroll past. */
    .fold { position: sticky; left: calc(var(--plot-w, 0px) + 4px); display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 2px 8px; border: 0; border-radius: var(--radius-sm); background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
    .fold:hover { background: var(--surface-hover); }
    .fold app-icon { flex: none; color: var(--text-muted); }
    .fold-label { white-space: nowrap; }
    .none { margin: 0; padding: 36px 0; text-align: center; color: var(--text-muted); }
    /* Missing data, marked as in the table seen row by row. */
    .gap-line { display: block; margin-top: 2px; }
    .data-table thead th:has(.gap-line) { padding-top: 6px; padding-bottom: 6px; }
    .gap-count { font-size: 0.6875rem; font-weight: 600; color: var(--warning); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .gap-blank { font-size: 0.6875rem; }
    .data-table td.is-gap { background: var(--warning-soft); }
    /* Rows striped as the table seen row by row is: every cell, the plot too, on the same solid ground with its row's stripe
       over it, so the plot reads as part of its record (it must be solid to hide what scrolls under it). */
    .data-table.is-zebra { --zebra: var(--row-stripe); }
    .data-table.is-zebra tbody tr:nth-child(even) { --row-bg: linear-gradient(var(--zebra), var(--zebra)); }
    .data-table.is-zebra td { background-image: var(--row-bg, none); }
    .data-table.is-zebra td:not(.is-gap) { background-color: var(--surface-solid); }
    .data-table.is-zebra tbody tr:hover td:not(.is-gap) { background-image: linear-gradient(var(--row-hover), var(--row-hover)), var(--row-bg, none); }
    .gap { font-size: 0.75rem; font-weight: 600; color: var(--warning); }
  `,
})
export class ApplicationTable {
  readonly sheet = input.required<SheetWithRows>();
  /** The plots to show, as the page sees them (its search kept, and only those missing something while Missing data is on). */
  readonly pivot = input.required<ApplicationPivot | null>();
  readonly searching = input(false);
  /** Each plot's zone (by the plot's name, lower-cased): its name, said on hover over the plot. */
  readonly zones = input<ReadonlyMap<string, { name: string; colour: string }> | null>(null);
  /** The page's missing data, when its switch shows it: each column with a gap (none: not shown). */
  readonly missing = input<ReadonlyMap<string, number> | null>(null);

  readonly pageSize = signal(savedPageSize());
  readonly page = signal(0);
  readonly folded = signal<ReadonlySet<string>>(new Set());
  private readonly plotHead = viewChild<ElementRef<HTMLElement>>('plotHead');
  /** How wide the plot column is drawn: an application's name stops just past it as the table scrolls sideways. */
  readonly plotWidth = signal(0);
  readonly shown = computed(() => pageSlice(this.pivot()?.lines ?? [], this.page(), this.pageSize()));

  /** The column a folded application keeps: its date (one with something in it, where a table has a date nobody fills in), else its first. */
  readonly first = computed<Column>(() => {
    const pivot = this.pivot();
    const fields = pivot?.layout.fields ?? [];
    // An application with a status (the Fertilizer tab's) folds to it: how it stands.
    if (pivot?.layout.status) return pivot.layout.status;
    const filled = (field: Column) => !!pivot?.lines.some((line) => [...line.done.values()].some((done) => !!done[field.key]));
    const dates = fields.filter((field) => field.type === 'date');
    return dates.find(filled) ?? dates[0] ?? fields[0];
  });
  /** What is told of each application, its date first (the column it folds to), then the rest in the table's order. */
  private readonly ordered = computed<Column[]>(() => {
    const layout = this.pivot()?.layout;
    return layout ? shownOrder(layout, this.first()) : [];
  });

  /** Under each application's field, on how many of the plots shown it is missing (Missing data on). */
  private readonly gapCounts = computed(() => {
    const pivot = this.pivot();
    const gaps = this.missing();
    const counts = new Map<string, number>();
    if (!pivot || !gaps) return counts;
    for (const line of pivot.lines) {
      for (const round of pivot.rounds) {
        for (const field of pivot.layout.fields) {
          if (isGap(line, round, field.key, gaps)) counts.set(`${round}\n${field.key}`, (counts.get(`${round}\n${field.key}`) ?? 0) + 1);
        }
      }
    }
    return counts;
  });

  readonly emptyText = computed(() => {
    if (this.missing()) return this.searching() ? 'No plots missing anything match the search.' : 'Nothing missing: every plot has all its applications filled in.';
    return this.searching() ? 'No plots match the search.' : 'No rows yet — Sync them from the Google Sheet.';
  });

  constructor() {
    // Another table: every application starts open (Fold all folds them to one column each, to look over many at once).
    effect(() => {
      this.sheet().sheetId;
      untracked(() => this.folded.set(new Set()));
    });
    // Other plots (a search, Missing data on or off): from the first page again.
    effect(() => {
      this.pivot();
      this.missing();
      untracked(() => this.page.set(0));
    });
  }

  /** The plot column's width, as drawn (read when the table scrolls: only then does a name need to stop past it). */
  measure() {
    const width = this.plotHead()?.nativeElement.getBoundingClientRect().width ?? 0;
    if (width !== this.plotWidth()) this.plotWidth.set(width);
  }

  gapCount(round: string, key: string): number {
    return this.gapCounts().get(`${round}\n${key}`) ?? 0;
  }

  /** A cell to mark as missing: its plot's application is there and has nothing in this column. */
  gap(line: ApplicationLine, round: string, field: Column): boolean {
    const gaps = this.missing();
    return !!gaps && isGap(line, round, field.key, gaps);
  }

  /** A folded application with something missing out of sight: what, in words (none: nothing). */
  hiddenGaps(line: ApplicationLine, round: string): string {
    const gaps = this.missing();
    const pivot = this.pivot();
    if (!gaps || !pivot || !this.folded().has(round)) return '';
    const hidden = gapsOf(pivot, line, round, gaps).filter((field) => field.key !== this.first()?.key);
    return hidden.length ? `Nothing entered for ${hidden.map((field) => columnLabel(field)).join(', ')}: open the ${round} to see` : '';
  }

  zoneOf(plot: string) {
    return this.zones()?.get(plot.trim().toLowerCase()) ?? null;
  }

  /**
   * The fields nobody has filled in on any plot (Planned date and Actual date of a farm that doesn't keep them): left out, so the
   * applications fit beside each other. With Missing data on they stay: an empty column is what it is looking for.
   */
  private readonly blankFields = computed<ReadonlySet<string>>(() => {
    const pivot = this.pivot();
    if (!pivot || this.missing() || !pivot.lines.length) return new Set();
    const filled = new Set<string>();
    for (const line of pivot.lines) for (const done of line.done.values()) for (const [key, text] of Object.entries(done)) if (text) filled.add(key);
    // A field the layout says to always show (Fertigation's Planned date, Actual date…) stays, empty or not.
    return new Set(pivot.layout.fields.filter((field) => !filled.has(field.key) && !pivot.layout.always?.has(field.key)).map((field) => field.key));
  });
  private readonly openFields = computed(() => {
    const first = this.first()?.key;
    const blank = this.blankFields();
    return this.ordered().filter((field) => field.key === first || !blank.has(field.key));
  });

  shownFields(round: string): Column[] {
    return this.folded().has(round) ? [this.first()].filter(Boolean) : this.openFields();
  }

  toggle(round: string) {
    this.folded.update((set) => {
      const next = new Set(set);
      if (!next.delete(round)) next.add(round);
      return next;
    });
  }

  label(column: Column | undefined) {
    return column ? (this.pivot()?.layout.labels?.[column.key] ?? columnLabel(column)) : '';
  }

  right(column: Column) {
    return alignsRight(column);
  }
}
