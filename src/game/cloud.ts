import { Account, TablesDB, type Models } from 'appwrite';
import { APPWRITE_PROJECT_ID, client } from '../appwrite';
import { ADMIN_LABEL, ADMIN_USER_ID } from './settings-contract';

/** An empty project id keeps the game fully offline instead of calling a half-configured backend. */
export function cloudConfigured(): boolean {
  return APPWRITE_PROJECT_ID.trim() !== '';
}

export function cloudClient() {
  return client;
}

export const cloudTables = (): TablesDB => new TablesDB(cloudClient());
export const cloudAccount = (): Account => new Account(cloudClient());

/**
 * The Appwrite `admin` label can only be granted with a server API key.
 * Client-side checks are for honest UX; row/table permissions remain authoritative.
 */
export function isAdministrator(user: Pick<Models.User<Models.Preferences>, '$id' | 'labels'> | null): boolean {
  if (!user) return false;
  if (user.labels?.includes(ADMIN_LABEL)) return true;
  return ADMIN_USER_ID.trim() !== '' && user.$id === ADMIN_USER_ID;
}

export async function readAccount(): Promise<Models.User<Models.Preferences>> {
  return cloudAccount().get();
}
