import { effect, inject, Injectable, signal, untracked } from '@angular/core';

import { Api } from '@core/api';
import { SERVER_EDITION } from '@core/edition';
import { Google } from '@core/google/google';
import { MacList } from '@core/mac-list';
import { ServerSync } from '@core/server-sync';
import type { SheetWithRows } from '@core/models';
import { AppUpdater } from '@core/updater';
import { WorkbookStore } from '@core/workbook-store';
import { todayIso } from '@shared/sheet/columns';
import { allNotices, byImportance, type Notice } from './notices';

/** Whose notices the bell counts and the page lists: every MAC's, or only the open one's. */
export type NoticeScope = 'all' | 'mac';

const SCOPE_KEY = 'ukmac.notices.scope';
const NO_FAILURES: ReadonlyMap<number, string> = new Map();

/**
 * What needs attention, read from the app's state: the bell counts it and the Notifications page lists it, so both tell the same.
 * Every MAC's tables are read once (the open MAC's are the live ones, and a MAC left keeps what it had when it was left).
 */
@Injectable({ providedIn: 'root' })
export class NoticeFeed {
  private readonly api = inject(Api);
  private readonly store = inject(WorkbookStore);
  private readonly macs = inject(MacList);
  private readonly google = inject(Google);
  private readonly server = inject(ServerSync);
  private readonly updater = inject(AppUpdater);

  /** Every MAC's (the default), or only the MAC open: chosen on the Notifications page, kept on this Mac. */
  readonly scope = signal<NoticeScope>(localStorage.getItem(SCOPE_KEY) === 'mac' ? 'mac' : 'all');
  /** Each MAC's tables, as last read. */
  private readonly sheetsOf = signal<ReadonlyMap<number, readonly SheetWithRows[]>>(new Map());

  constructor() {
    // The MACs this person can open: read all their tables when the list changes (a MAC added, imported, signed in).
    effect(() => {
      const ids = this.macs.macs().map((mac) => mac.macId).join(',');
      const signedIn = SERVER_EDITION ? this.server.signedIn() : this.google.signedIn();
      // In the server version every pull may change any farm: read them again after each.
      if (SERVER_EDITION) this.server.lastPullAt();
      if (ids && signedIn) untracked(() => void this.readAll());
    });
    // The open MAC's tables, as they change.
    effect(() => {
      const book = this.store.workbook();
      if (book) untracked(() => this.sheetsOf.update((map) => new Map(map).set(book.mac.macId, book.sheets)));
    });
  }

  setScope(scope: NoticeScope) {
    this.scope.set(scope);
    localStorage.setItem(SCOPE_KEY, scope);
  }

  private async readAll() {
    try {
      const books = await this.api.getAllWorkbooks();
      const open = this.store.workbook();
      this.sheetsOf.set(new Map(books.map((book) => [book.mac.macId, book.mac.macId === open?.mac.macId ? open.sheets : book.sheets])));
    } catch {
      // The open MAC's are still told; the others wait for the next read.
    }
  }

  /**
   * The notices, the most important first: every MAC's, or (the scope set to one MAC, and a MAC open) the open MAC's; the app's
   * update with either. Read it inside a `computed`.
   */
  for(openMacId: number | null): Notice[] {
    const onlyOpen = this.scope() === 'mac' && openMacId !== null;
    const sheetsOf = this.sheetsOf();
    const macs = this.macs
      .macs()
      .filter((mac) => !onlyOpen || mac.macId === openMacId)
      .map((mac) => ({
        macId: mac.macId,
        macCode: mac.macCode,
        macName: mac.macName,
        sheets: mac.macId === openMacId && this.store.mac()?.macId === openMacId ? this.store.sheets() : (sheetsOf.get(mac.macId) ?? []),
      }));
    return byImportance(
      allNotices({
        macs,
        openMacId,
        // The server version has no Google Sheets: nothing of them is told.
        links: SERVER_EDITION ? [] : this.google.links(),
        failures: SERVER_EDITION ? NO_FAILURES : this.google.failures(),
        update: { offered: this.updater.update()?.version ?? null, installed: this.updater.installedVersion(), screens: this.updater.screensReady() },
        today: todayIso(),
        now: Date.now(),
      }),
    );
  }
}
