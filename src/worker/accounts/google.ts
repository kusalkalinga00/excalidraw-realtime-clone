export interface GoogleEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_TEST_BASE_URL?: string;
  AUTH_DEV_LINKS?: string;
  APP_ORIGIN?: string;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

/** Google sign-in needs both the OAuth client id and secret (trimmed). */
export const getGoogleConfig = (env: GoogleEnv): GoogleConfig | null => {
  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  if (clientId.length === 0 || clientSecret.length === 0) {
    return null;
  }
  return { clientId, clientSecret };
};

export const isGoogleConfigured = (env: GoogleEnv): boolean =>
  getGoogleConfig(env) !== null;
