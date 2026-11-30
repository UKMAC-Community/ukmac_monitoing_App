import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Api } from '@core/api';
import { MacList } from '@core/mac-list';
import type { PullReport, ServerStatus } from '@core/models';
import { PowerBi } from '@core/powerbi';
import { ServerSync } from '@core/server-sync';
import { Toasts } from '@core/toast';
import { WorkbookStore } from '@core/workbook-store';
import { ServerAccount } from './server-account';

const SIGNED_OUT: ServerStatus = { url: 'https://ukmac.example.test', signedIn: false, account: null, lastPullAt: null, lastError: null };
const SIGNED_IN: ServerStatus = {
  url: 'https://ukmac.example.test',
  signedIn: true,
  account: { userId: 3, email: 'manager@example.test', fullName: 'Sokha Manager', role: 'user' },
  lastPullAt: null,
  lastError: null,
};
const PULLED: PullReport = { macs: 1, sheets: 15, rows: 40, removed: 0, at: '2026-11-30 02:00:00', problems: [] };
/** Not anyone's password: only what the test types. */
const TYPED = 'typed-in-the-test-only';

describe('Settings › Server: sign in to the UKMAC server', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let shown: string[];
  let errors: string[];

  beforeEach(() => {
    shown = [];
    errors = [];
    api = {
      serverStatus: vi.fn(async () => SIGNED_OUT),
      serverSignIn: vi.fn(async () => SIGNED_IN),
      serverSignOut: vi.fn(async () => SIGNED_OUT),
      serverPull: vi.fn(async () => PULLED),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: Api, useValue: api },
        { provide: WorkbookStore, useValue: { saving: signal(0), refreshFromCopy: async () => false } },
        { provide: MacList, useValue: { macs: signal([]), refresh: async () => undefined } },
        { provide: PowerBi, useValue: { changed: () => undefined } },
        { provide: Toasts, useValue: { show: (text: string) => shown.push(text), error: (text: string) => errors.push(text) } },
      ],
    });
  });

  async function make() {
    await TestBed.inject(ServerSync).refreshStatus();
    const fixture = TestBed.createComponent(ServerAccount);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const field = (name: string) => root.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    const type = (name: string, value: string) => {
      field(name).value = value;
      field(name).dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const settle = async () => {
      for (let turn = 0; turn < 5; turn += 1) {
        await fixture.whenStable();
        await new Promise((done) => setTimeout(done));
      }
      fixture.detectChanges();
    };
    const submit = async () => {
      root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    };
    const button = (text: string) => [...root.querySelectorAll('button')].find((item) => item.textContent?.includes(text))!;
    return { fixture, root, field, type, submit, settle, button };
  }

  it('asks for the server address (the last one used, ready), the email and the password', async () => {
    const { field, button } = await make();
    expect(field('server').value).toBe('https://ukmac.example.test');
    expect(field('email').type).toBe('email');
    expect(field('password').type).toBe('password');
    expect(field('password').getAttribute('autocomplete')).toBe('current-password');
    expect(button('Sign in').disabled).toBe(true);
  });

  it('signs in with what was typed, empties the password field, then shows the account', async () => {
    const { root, field, type, submit, fixture, button } = await make();
    type('email', ' manager@example.test ');
    type('password', TYPED);
    expect(button('Sign in').disabled).toBe(false);
    await submit();
    expect(api['serverSignIn']).toHaveBeenCalledWith('https://ukmac.example.test', 'manager@example.test', TYPED);
    // Signed in: the form has gone; the account, Sync now and Sign out are there.
    expect(root.querySelector('input[name="password"]')).toBeNull();
    expect(root.textContent).toContain('Sokha Manager');
    expect(root.textContent).toContain('manager@example.test');
    expect(root.querySelector('.badge')?.textContent).toContain('Farm team');
    expect(button('Sync now')).toBeTruthy();
    expect(button('Sign out')).toBeTruthy();
    expect(shown).toContain('Signed in as manager@example.test');
    // The password is kept nowhere on the page: only whether something was typed.
    const page = fixture.componentInstance;
    expect([page.url(), page.email(), page.error(), String(page.hasPassword())]).not.toContain(TYPED);
    expect(field('server')).toBeNull();
  });

  it("shows the server's error text when sign-in fails, with the password field emptied", async () => {
    api['serverSignIn'].mockRejectedValueOnce('The email or password is wrong.');
    const { root, field, type, submit } = await make();
    type('email', 'manager@example.test');
    type('password', TYPED);
    await submit();
    expect(root.querySelector('.alert-box.error')?.textContent).toContain('The email or password is wrong.');
    expect(field('password').value).toBe('');
    expect(field('email').value).toBe('manager@example.test');
    expect(TestBed.inject(ServerSync).signedIn()).toBe(false);
  });

  it('once signed in: Sync now pulls, and Sign out brings the sign-in back', async () => {
    api['serverStatus'].mockResolvedValue(SIGNED_IN);
    const { root, button, settle } = await make();
    expect(root.textContent).toContain('Not synced yet');
    button('Sync now').click();
    await settle();
    expect(api['serverPull']).toHaveBeenCalledWith(null);
    expect(root.querySelector('.sync-state')?.textContent).toContain('Synced');
    button('Sign out').click();
    await settle();
    expect(api['serverSignOut']).toHaveBeenCalled();
    expect(root.querySelector('input[name="password"]')).toBeTruthy();
    expect(shown).toContain('Signed out of the UKMAC server.');
  });

  it('says why the last sync failed', async () => {
    api['serverStatus'].mockResolvedValue(SIGNED_IN);
    api['serverPull'].mockRejectedValueOnce("Can't reach the UKMAC server. Check the internet connection.");
    const { root, button, settle } = await make();
    button('Sync now').click();
    await settle();
    expect(root.querySelector('.sync-state.is-error')?.textContent).toContain("Not synced: Can't reach the UKMAC server.");
  });
});
