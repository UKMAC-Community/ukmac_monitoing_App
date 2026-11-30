import { ChangeDetectionStrategy, Component } from '@angular/core';

import { NO_TABLES_NOTE } from '@core/rights';
import { Icon } from '@shared/ui/icon';

/** Said plainly on a farm whose tables the person's role doesn't include (a visitor, a developer): nothing to fill in here. */
@Component({
  selector: 'app-no-tables-note',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="card note" role="note">
      <span class="tile-icon"><app-icon name="info" [size]="18" /></span>
      <div>
        <strong>{{ text }}</strong>
        <p>You can see the farm itself. An admin can change what your role includes.</p>
      </div>
    </div>
  `,
  styles: `
    :host { display: block; }
    .note { display: flex; align-items: flex-start; gap: 14px; padding: 18px 20px; }
    .tile-icon { flex: none; width: 36px; height: 36px; border-radius: 10px; background: var(--accent-soft); color: var(--accent); display: inline-flex; align-items: center; justify-content: center; }
    strong { display: block; font-size: 0.9375rem; font-weight: 600; }
    p { margin: 4px 0 0; font-size: 0.8125rem; line-height: 1.5; color: var(--text-muted); }
  `,
})
export class NoTablesNote {
  readonly text = NO_TABLES_NOTE;
}
