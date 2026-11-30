import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { makeMac } from '@shared/testing/test-helpers';
import { MacList } from './mac-list';
import type { Mac, ServerAccount } from './models';
import { ALL_RIGHTS, canCreateFarms, farmRights, NO_RIGHTS, Rights, rightsFor, tablesNotInRole, type FarmRights } from './rights';
import { ServerSync } from './server-sync';
import { WorkbookStore } from './workbook-store';

const only = (granted: (keyof FarmRights)[]): FarmRights => ({
  ...NO_RIGHTS,
  ...Object.fromEntries(granted.map((name) => [name, true])),
});

describe('rights: what each role may do on a farm (docs/SERVER.md)', () => {
  it('admin: everything', () => {
    expect(rightsFor('admin', true)).toEqual(ALL_RIGHTS);
  });

  it('farm_staff: add, edit and delete rows only (no order, no import, no tables, columns or farms)', () => {
    expect(rightsFor('farm_staff', true)).toEqual(only(['canEditRows', 'canDeleteRows']));
  });

  it('manager: read only', () => {
    expect(rightsFor('manager', true)).toEqual(NO_RIGHTS);
  });

  it('visitor and developer: nothing (the server gives them no tables)', () => {
    expect(rightsFor('visitor', true)).toEqual(NO_RIGHTS);
    expect(rightsFor('developer', true)).toEqual(NO_RIGHTS);
  });

  it('a role not known, or none, gives nothing', () => {
    expect(rightsFor(null, true)).toEqual(NO_RIGHTS);
    expect(rightsFor(undefined, true)).toEqual(NO_RIGHTS);
    expect(rightsFor('owner', true)).toEqual(NO_RIGHTS);
    expect(rightsFor('Admin', true)).toEqual(NO_RIGHTS);
  });

  it('the Google version has no roles: everything, whatever the role says', () => {
    for (const role of ['admin', 'farm_staff', 'manager', 'visitor', 'developer', null]) expect(rightsFor(role, false)).toEqual(ALL_RIGHTS);
    expect(farmRights(null, false)).toEqual(ALL_RIGHTS);
  });

  it("a farm's rights follow its myRole; no farm gives nothing", () => {
    expect(farmRights({ myRole: 'admin' }, true)).toEqual(ALL_RIGHTS);
    expect(farmRights({ myRole: 'farm_staff' }, true).canEditRows).toBe(true);
    expect(farmRights({ myRole: 'manager' }, true).canEditRows).toBe(false);
    expect(farmRights(null, true)).toEqual(NO_RIGHTS);
  });

  it('only an admin account may make a new farm', () => {
    expect(canCreateFarms({ role: 'admin' }, true)).toBe(true);
    expect(canCreateFarms({ role: 'developer' }, true)).toBe(false);
    expect(canCreateFarms({ role: 'user' }, true)).toBe(false);
    expect(canCreateFarms(null, true)).toBe(false);
    expect(canCreateFarms(null, false)).toBe(true);
  });

  it('says a farm has no tables for the role only for those whose role leaves them out', () => {
    expect(tablesNotInRole({ myRole: 'visitor' }, 0, true)).toBe(true);
    expect(tablesNotInRole({ myRole: 'developer' }, 0, true)).toBe(true);
    expect(tablesNotInRole({ myRole: 'farm_staff' }, 0, true)).toBe(true);
    // An admin's or a manager's farm with no tables has none: no note (the usual "No tables yet").
    expect(tablesNotInRole({ myRole: 'admin' }, 0, true)).toBe(false);
    expect(tablesNotInRole({ myRole: 'manager' }, 0, true)).toBe(false);
    // Tables shown: nothing to say.
    expect(tablesNotInRole({ myRole: 'visitor' }, 3, true)).toBe(false);
    expect(tablesNotInRole({ myRole: 'visitor' }, 0, false)).toBe(false);
    expect(tablesNotInRole(null, 0, true)).toBe(false);
  });
});

describe('Rights: the open farm, as the screens ask', () => {
  let open: ReturnType<typeof signal<Mac | null>>;
  let listed: ReturnType<typeof signal<Mac[]>>;
  let signedIn: ReturnType<typeof signal<boolean>>;
  let account: ReturnType<typeof signal<ServerAccount | null>>;
  let rights: Rights;

  beforeEach(() => {
    open = signal<Mac | null>(makeMac({ macId: 4, myRole: 'farm_staff' }));
    listed = signal<Mac[]>([makeMac({ macId: 4, myRole: 'admin' })]);
    signedIn = signal(true);
    account = signal<ServerAccount | null>({ userId: 1, email: 'admin@example.test', fullName: 'Admin', role: 'admin' });
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkbookStore, useValue: { mac: open } },
        { provide: MacList, useValue: { macs: listed } },
        { provide: ServerSync, useValue: { signedIn, account } },
      ],
    });
    rights = TestBed.inject(Rights);
  });

  it("follows the open farm's role", () => {
    expect(rights.open()).toEqual(rightsFor('farm_staff', true));
    open.set(makeMac({ macId: 4, myRole: 'manager' }));
    expect(rights.open()).toEqual(NO_RIGHTS);
  });

  it("takes the farm list's role for a farm read without one", () => {
    open.set(makeMac({ macId: 4, myRole: null }));
    expect(rights.open()).toEqual(ALL_RIGHTS);
    expect(rights.of(makeMac({ macId: 9, myRole: null }))).toEqual(NO_RIGHTS);
  });

  it('gives nothing while signed out of the server, whatever the copy last said', () => {
    signedIn.set(false);
    account.set(null);
    expect(rights.open()).toEqual(NO_RIGHTS);
    expect(rights.of(makeMac({ myRole: 'admin' }))).toEqual(NO_RIGHTS);
    expect(rights.canCreateFarms()).toBe(false);
  });

  it('lets only an admin account make a farm', () => {
    expect(rights.canCreateFarms()).toBe(true);
    account.set({ userId: 2, email: 'staff@example.test', fullName: 'Staff', role: 'user' });
    expect(rights.canCreateFarms()).toBe(false);
  });
});
