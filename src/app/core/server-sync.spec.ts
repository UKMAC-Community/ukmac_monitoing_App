import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Api } from './api';
import { AutoSync } from './auto-sync';
import { Google } from './google/google';
import { MacList } from './mac-list';
import type { PullReport, ServerStatus } from './models';
import { PowerBi } from './powerbi';
import { agoText, FOCUS_GAP_MS, PULL_EVERY_MS, SAVE_WAIT_MS, ServerSync } from './server-sync';
import { Toasts } from './toast';
import { WorkbookStore } from './workbook-store';

const SIGNED_IN: ServerStatus = {
  url: 'https://ukmac.example.test',
  signedIn: true,
  account: { userId: 7, email: 'staff@example.test', fullName: 'Farm Staff', role: 'user' },
  lastPullAt: '2026-11-30 01:00:00',
  lastError: null,
};
const SIGNED_OUT: ServerStatus = { url: 'https://ukmac.example.test', signedIn: false, account: null, lastPullAt: null, lastError: null };

const report = (at: string, problems: string[] = []): PullReport => ({ macs: 2, sheets: 15, rows: 120, removed: 0, at, problems });

/** A promise resolved from outside: a pull that is still under way. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('ServerSync: the copy on this computer follows the UKMAC server', () => {
  let api: {
    serverStatus: ReturnType<typeof vi.fn>;
    serverSignIn: ReturnType<typeof vi.fn>;
    serverSignOut: ReturnType<typeof vi.fn>;
    serverPull: ReturnType<typeof vi.fn>;
  };
  let saving: ReturnType<typeof signal<number>>;
  let refreshFromCopy: ReturnType<typeof vi.fn>;
  let refreshMacs: ReturnType<typeof vi.fn>;
  let powerBiChanged: ReturnType<typeof vi.fn>;
  let sync: ServerSync;
  let pulls = 0;

  /** Lets what is waiting on promises (and timers due now) run. */
  const settle = async () => {
    for (let turn = 0; turn < 20; turn += 1) await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T02:00:00Z'));
    pulls = 0;
    api = {
      serverStatus: vi.fn(async () => SIGNED_IN),
      serverSignIn: vi.fn(async () => SIGNED_IN),
      serverSignOut: vi.fn(async () => SIGNED_OUT),
      serverPull: vi.fn(async () => {
        pulls += 1;
        return report(`2026-11-30 02:0${pulls}:00`);
      }),
    };
    saving = signal(0);
    refreshFromCopy = vi.fn(async () => false);
    refreshMacs = vi.fn(async () => undefined);
    powerBiChanged = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: Api, useValue: api },
        { provide: WorkbookStore, useValue: { saving, refreshFromCopy } },
        { provide: MacList, useValue: { macs: signal([]), refresh: refreshMacs } },
        { provide: PowerBi, useValue: { changed: powerBiChanged } },
      ],
    });
    sync = TestBed.inject(ServerSync);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('loads the status at start and, signed in, pulls every farm at once', async () => {
    await sync.init();
    await settle();
    expect(api.serverStatus).toHaveBeenCalledTimes(1);
    expect(sync.signedIn()).toBe(true);
    expect(sync.account()?.email).toBe('staff@example.test');
    expect(api.serverPull).toHaveBeenCalledTimes(1);
    expect(api.serverPull).toHaveBeenCalledWith(null);
    expect(sync.lastPullAt()).toBe('2026-11-30 02:01:00');
  });

  it('does not pull while nobody is signed in, and starts signed out when the status cannot be read', async () => {
    api.serverStatus.mockRejectedValue('The app could not read its server settings.');
    await sync.init();
    await settle();
    expect(sync.status()?.signedIn).toBe(false);
    expect(await sync.pull()).toBeNull();
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS * 2);
    expect(api.serverPull).not.toHaveBeenCalled();
  });

  it('pulls again every 2 minutes while the app is open', async () => {
    await sync.init();
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS);
    expect(api.serverPull).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS);
    expect(api.serverPull).toHaveBeenCalledTimes(3);
  });

  it('never runs two pulls at once: a pull asked for meanwhile joins the one under way', async () => {
    const slow = deferred<PullReport>();
    api.serverPull.mockReturnValueOnce(slow.promise);
    // The pull at start is still under way when Sync now is pressed, twice, and when the timer's turn comes.
    await sync.init();
    const first = sync.pull();
    const second = sync.pull();
    expect(second).toBe(first);
    expect(sync.pulling()).toBe(true);
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS);
    window.dispatchEvent(new Event('focus'));
    expect(api.serverPull).toHaveBeenCalledTimes(1);
    slow.resolve(report('2026-11-30 02:10:00'));
    expect(await first).toEqual(report('2026-11-30 02:10:00'));
    await settle();
    expect(sync.pulling()).toBe(false);
    await sync.pull();
    expect(api.serverPull).toHaveBeenCalledTimes(2);
  });

  it('never pulls while a change is being saved, and pulls once the saving is done', async () => {
    await sync.refreshStatus();
    saving.set(1);
    expect(await sync.pull()).toBeNull();
    expect(api.serverPull).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS * 3);
    expect(api.serverPull).not.toHaveBeenCalled();
    saving.set(0);
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    expect(api.serverPull).toHaveBeenCalledTimes(1);
  });

  it('reads the farm list and the open farm again after a pull (the Power BI file follows a change)', async () => {
    await sync.refreshStatus();
    await sync.pull();
    expect(refreshMacs).toHaveBeenCalledTimes(1);
    expect(refreshFromCopy).toHaveBeenCalledTimes(1);
    expect(powerBiChanged).not.toHaveBeenCalled();
    refreshFromCopy.mockResolvedValueOnce(true);
    await sync.pull();
    expect(refreshFromCopy).toHaveBeenCalledTimes(2);
    expect(powerBiChanged).toHaveBeenCalledTimes(1);
  });

  it('does not read the open farm again while a save has started meanwhile', async () => {
    await sync.refreshStatus();
    const slow = deferred<PullReport>();
    api.serverPull.mockReturnValueOnce(slow.promise);
    const pulling = sync.pull();
    saving.set(1);
    slow.resolve(report('2026-11-30 02:10:00'));
    await pulling;
    expect(refreshMacs).toHaveBeenCalledTimes(1);
    expect(refreshFromCopy).not.toHaveBeenCalled();
  });

  it('keeps the error of a failed pull (and the last good time) until a pull works', async () => {
    await sync.init();
    await settle();
    expect(sync.lastPullAt()).toBe('2026-11-30 02:01:00');
    api.serverPull.mockRejectedValueOnce("Can't reach the UKMAC server. Check the internet connection.");
    expect(await sync.pull()).toBeNull();
    expect(sync.lastError()).toBe("Can't reach the UKMAC server. Check the internet connection.");
    expect(sync.lastPullAt()).toBe('2026-11-30 02:01:00');
    expect(refreshMacs).toHaveBeenCalledTimes(1);
    // Still there after the status is read again, and through a pull that waits.
    await sync.refreshStatus();
    expect(sync.lastError()).toContain("Can't reach");
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS);
    await settle();
    expect(sync.lastError()).toBeNull();
    expect(sync.lastPullAt()).toBe('2026-11-30 02:02:00');
  });

  it("keeps what went wrong inside a pull that worked (a farm it couldn't bring)", async () => {
    await sync.refreshStatus();
    api.serverPull.mockResolvedValueOnce(report('2026-11-30 02:10:00', ['Farm B could not be read: the server said no.']));
    await sync.pull();
    expect(sync.lastError()).toBe('Farm B could not be read: the server said no.');
    expect(sync.lastPullAt()).toBe('2026-11-30 02:10:00');
  });

  it('shows the person signed out when a pull finds the sign-in has ended', async () => {
    await sync.refreshStatus();
    api.serverPull.mockRejectedValueOnce('Your sign-in has ended. Sign in again in Settings.');
    api.serverStatus.mockResolvedValueOnce(SIGNED_OUT);
    await sync.pull();
    expect(sync.signedIn()).toBe(false);
    expect(sync.lastError()).toBe('Your sign-in has ended. Sign in again in Settings.');
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS);
    expect(api.serverPull).toHaveBeenCalledTimes(1);
  });

  it('pulls when the window gets focus, but not straight after another pull', async () => {
    await sync.init();
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(FOCUS_GAP_MS + 1);
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(2);
  });

  it('waits while a table is open to be edited in the sheet view, and pulls once it is let go', async () => {
    await sync.refreshStatus();
    const release = sync.hold();
    expect(await sync.pull()).toBeNull();
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS);
    expect(api.serverPull).not.toHaveBeenCalled();
    release();
    release();
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(1);
  });

  it('keeps waiting when a hold is let go and taken again at once (another table opened in the sheet view)', async () => {
    await sync.refreshStatus();
    const first = sync.hold();
    await sync.pull();
    first();
    const second = sync.hold();
    await settle();
    expect(api.serverPull).not.toHaveBeenCalled();
    second();
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(1);
  });

  it('signs in with the address, email and password; the sign-in brought the copy up to date, so no second pull', async () => {
    api.serverStatus.mockResolvedValueOnce(SIGNED_OUT);
    await sync.refreshStatus();
    expect(sync.signedIn()).toBe(false);
    expect(await sync.signIn(' https://ukmac.example.test ', ' staff@example.test ', 'not-a-real-password')).toBeNull();
    expect(api.serverSignIn).toHaveBeenCalledWith('https://ukmac.example.test', 'staff@example.test', 'not-a-real-password');
    expect(sync.signedIn()).toBe(true);
    await settle();
    expect(api.serverPull).not.toHaveBeenCalled();
    expect(refreshMacs).toHaveBeenCalled();
  });

  it("says the server's reason when it refuses the sign-in, and stays signed out", async () => {
    api.serverStatus.mockResolvedValueOnce(SIGNED_OUT);
    await sync.refreshStatus();
    api.serverSignIn.mockRejectedValueOnce('The email or password is wrong.');
    expect(await sync.signIn('https://ukmac.example.test', 'staff@example.test', 'wrong')).toBe('The email or password is wrong.');
    expect(sync.signedIn()).toBe(false);
    expect(sync.signingIn()).toBe(false);
    await settle();
    expect(api.serverPull).not.toHaveBeenCalled();
  });

  it('signs out, keeping the server address', async () => {
    await sync.refreshStatus();
    expect(await sync.signOut()).toBeNull();
    expect(sync.signedIn()).toBe(false);
    expect(sync.account()).toBeNull();
    expect(sync.status()?.url).toBe('https://ukmac.example.test');
  });

  it('stops its timer when the app goes', async () => {
    await sync.init();
    await settle();
    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(PULL_EVERY_MS * 3);
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(api.serverPull).toHaveBeenCalledTimes(1);
  });
});

describe('the Google auto-sync in the server version', () => {
  it('does not start: no timer, no listener, no Google call', async () => {
    vi.useFakeTimers();
    try {
      const getSetting = vi.fn(async () => null);
      const googleFileInfo = vi.fn();
      TestBed.configureTestingModule({
        providers: [
          { provide: Api, useValue: { getSetting, setSetting: async () => undefined, googleFileInfo } },
          { provide: Google, useValue: { signedIn: signal(true), links: signal([]), failures: signal(new Map()), syncing: signal(new Set()) } },
          { provide: WorkbookStore, useValue: { saving: () => 0 } },
          { provide: Toasts, useValue: { show: vi.fn() } },
        ],
      });
      await TestBed.inject(AutoSync).init();
      expect(vi.getTimerCount()).toBe(0);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(getSetting).not.toHaveBeenCalled();
      expect(googleFileInfo).not.toHaveBeenCalled();
    } finally {
      TestBed.resetTestingModule();
      vi.useRealTimers();
    }
  });
});

describe('agoText', () => {
  const now = Date.parse('2026-11-30T02:00:00Z');
  it('says how long ago, in plain words', () => {
    expect(agoText(null, now)).toBe('never');
    expect(agoText('2026-11-30 01:59:50', now)).toBe('just now');
    expect(agoText('2026-11-30 01:58:00', now)).toBe('2 min ago');
    expect(agoText('2026-11-29 23:00:00', now)).toBe('3 h ago');
    expect(agoText('2026-11-27 02:00:00', now)).toBe('27/11/2026');
  });
});
