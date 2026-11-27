import { Injectable, signal } from '@angular/core';

/** The sidebar: open, or folded to its icon rail (folded only while a table is open as a spreadsheet, as the system's sheet view does). */
@Injectable({ providedIn: 'root' })
export class Shell {
  readonly collapsed = signal(false);
  private before: boolean | null = null;

  toggle() {
    this.collapsed.update((value) => !value);
    this.before = null;
  }

  /** A table opened: fold the sidebar, remembering how it was. */
  enterSheet() {
    if (this.before === null) this.before = this.collapsed();
    this.collapsed.set(true);
  }

  /** Off the table: back to how it was. */
  leaveSheet() {
    if (this.before !== null) this.collapsed.set(this.before);
    this.before = null;
  }

  /** The Soft icon rail's bottom piece (notices, weather, AI chat, settings): shown, or closed down to its one button (kept on this computer). Separate from the sidebar's fold. */
  readonly railHidden = signal(readRailHidden());

  toggleRail() {
    this.railHidden.update((hidden) => !hidden);
    try {
      localStorage.setItem(RAIL_KEY, this.railHidden() ? '1' : '0');
    } catch {
      // Storage off: it stays as chosen for as long as the app is open.
    }
  }
}

const RAIL_KEY = 'ukmac.rail.hidden';

function readRailHidden(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === '1';
  } catch {
    return false;
  }
}
