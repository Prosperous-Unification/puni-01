import { refusePaths } from './refuse-paths';

export const accountChangePaths = [
  '/change-password',
  '/update-user',
  '/link-social',
  '/unlink-account',
  '/passkey/generate-register-options',
  '/passkey/update-passkey',
  '/passkey/delete-passkey',
] as const;

/** better-auth does not ask how a session was made before it changes the account, so none may. */
export const accountChangeHook = refusePaths(accountChangePaths, {
  error: 'account-change-refused',
  error_description: 'auth does not let a session change its account this way',
});
