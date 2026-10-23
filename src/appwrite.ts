import { Client } from 'appwrite';

const env = import.meta.env ?? {};

export const APPWRITE_ENDPOINT = env.VITE_APPWRITE_ENDPOINT || 'https://fra.cloud.appwrite.io/v1';
export const APPWRITE_PROJECT_ID = env.VITE_APPWRITE_PROJECT_ID || '6adb29730030fb25ea16';
export const APPWRITE_PROJECT_NAME = 'My first project';

/** Shared client for every entry (game, leaderboard, admin). */
export const client = new Client()
  .setEndpoint(APPWRITE_ENDPOINT)
  .setProject(APPWRITE_PROJECT_ID);

let pingPromise: Promise<boolean> | null = null;

/** Runs at most once per page load so the setup can be confirmed in the console. */
export function pingAppwrite(): Promise<boolean> {
  if (!pingPromise) {
    pingPromise = client.ping()
      .then(() => {
        console.info(`[Appwrite] connected · ${APPWRITE_PROJECT_NAME} (${APPWRITE_PROJECT_ID})`);
        return true;
      })
      .catch((error: unknown) => {
        console.warn('[Appwrite] ping failed', error);
        return false;
      });
  }
  return pingPromise;
}
