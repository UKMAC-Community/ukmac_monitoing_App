import { computed, inject, Injectable } from '@angular/core';

import { SERVER_EDITION } from './edition';
import { MacList } from './mac-list';
import type { Mac, ServerAccount } from './models';
import { ServerSync } from './server-sync';
import { WorkbookStore } from './workbook-store';

/**
 * What the signed-in person may do on a farm, from their role there (`Mac.myRole`, docs/SERVER.md "Roles in the app"). The
 * screen hides or turns off what they can't do, so it stays honest; the server still checks every change itself.
 */
export interface FarmRights {
  /** Add rows and change what is in them. */
  canEditRows: boolean;
  canDeleteRows: boolean;
  /** Change the rows' order (a sort or a move saved). */
  canReorderRows: boolean;
  /** Tables and their columns: make, rename and delete a table, add, change, move and delete its columns, save its dashboard. */
  canChangeStructure: boolean;
  /** Bring rows in from an Excel file, and undo an import. */
  canImport: boolean;
  /** Change and delete the farm itself. */
  canManageFarms: boolean;
}

/** Everything (an admin; and the Google version, which has no roles). */
export const ALL_RIGHTS: FarmRights = Object.freeze({
  canEditRows: true,
  canDeleteRows: true,
  canReorderRows: true,
  canChangeStructure: true,
  canImport: true,
  canManageFarms: true,
});

/** Nothing: read only. */
export const NO_RIGHTS: FarmRights = Object.freeze({
  canEditRows: false,
  canDeleteRows: false,
  canReorderRows: false,
  canChangeStructure: false,
  canImport: false,
  canManageFarms: false,
});

/** Farm staff: add, change and delete rows (the server keeps them to their own rows, in the tables given to them). */
const FARM_STAFF: FarmRights = Object.freeze({ ...NO_RIGHTS, canEditRows: true, canDeleteRows: true });

/**
 * The rights a role gives on a farm. admin: everything; farm_staff: add, edit and delete rows only; manager: read only;
 * visitor and developer: nothing (the server gives them no tables). A role not known, or none, gives nothing.
 */
export function rightsFor(role: string | null | undefined, serverEdition = SERVER_EDITION): FarmRights {
  if (!serverEdition) return ALL_RIGHTS;
  switch (role) {
    case 'admin':
      return ALL_RIGHTS;
    case 'farm_staff':
      return FARM_STAFF;
    default:
      return NO_RIGHTS;
  }
}

/** The rights on a farm (none when no farm is given). */
export function farmRights(mac: Pick<Mac, 'myRole'> | null | undefined, serverEdition = SERVER_EDITION): FarmRights {
  if (!serverEdition) return ALL_RIGHTS;
  return mac ? rightsFor(mac.myRole, serverEdition) : NO_RIGHTS;
}

/** Whether the account may make a new farm: only an admin (a new farm belongs to no farm's role yet). */
export function canCreateFarms(account: Pick<ServerAccount, 'role'> | null | undefined, serverEdition = SERVER_EDITION): boolean {
  if (!serverEdition) return true;
  return account?.role === 'admin';
}

/**
 * A farm shown without tables because the person's role there doesn't include them (a visitor or a developer, or farm staff
 * given none): the screen says so plainly instead of offering to fill tables that aren't there.
 */
export function tablesNotInRole(mac: Pick<Mac, 'myRole'> | null | undefined, tableCount: number, serverEdition = SERVER_EDITION): boolean {
  if (!serverEdition || !mac || tableCount > 0) return false;
  return mac.myRole !== 'admin' && mac.myRole !== 'manager';
}

/** What the screen says on a farm with no tables for the person's role. */
export const NO_TABLES_NOTE = "Your role on this farm doesn't include its tables.";

/**
 * The rights on the open farm, and whether the account may make farms, as signals for the screens. Signed out of the server
 * nothing can be changed (the server would refuse it), whatever the copy on this computer last said.
 */
@Injectable({ providedIn: 'root' })
export class Rights {
  private readonly store = inject(WorkbookStore);
  private readonly server = inject(ServerSync);
  private readonly macs = inject(MacList);

  /** On the farm open now. */
  readonly open = computed(() => this.of(this.store.mac()));
  readonly canCreateFarms = computed(() => canCreateFarms(this.server.account()));

  of(mac: Pick<Mac, 'macId' | 'myRole'> | null | undefined): FarmRights {
    if (!SERVER_EDITION) return ALL_RIGHTS;
    if (!this.server.signedIn() || !mac) return NO_RIGHTS;
    // A farm read without its role (a Mac given back by a change, say): the farm list's says it.
    const role = mac.myRole ?? this.macs.macs().find((listed) => listed.macId === mac.macId)?.myRole ?? null;
    return rightsFor(role);
  }
}
