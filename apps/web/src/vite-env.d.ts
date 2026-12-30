interface ImportMetaEnv {
  /** Experimental calls, only in a non-release build while V-007 remains open. */
  readonly VITE_OM_CALLS?: string;
  /** Experimental group calls (ADR-0293, ADR-0300), only in a non-release build until the whole feature is done. */
  readonly VITE_OM_GROUP_CALLS?: string;
  readonly VITE_OM_EXPRESSIVE_MEDIA?: string;
  readonly VITE_OM_PORTABILITY?: string;
  /** "1" turns channels (ADR-0365) on in a dev bundle; release builds have them. */
  readonly VITE_OM_BOTS?: string;
  readonly VITE_OM_CHANNELS?: string;
  readonly VITE_OM_LOCAL_DELIVERY?: string;
  /** "0" leaves out finding people by name@domain and publishing your own address (ADR-0290). On otherwise, release builds included. */
  readonly VITE_OM_DISCOVERY?: string;
  /** "1" only for `pnpm build:harness` and dev; selects the dev-only Core harness entry. */
  readonly VITE_OM_DEV_HARNESS?: string;
  /** "1" only for `pnpm build:core-e2e`; selects the real Core with the in-page TEST loopback provider. */
  readonly VITE_OM_E2E_CORE?: string;
  /** Engineering build only (ADR-0299): the app over the engineering Core module with the scoped services. Dev bundles only. */
  readonly VITE_OM_SCOPE_ENGINES?: string;
  /** Dev and test bundles only (a signed build refuses it, ADR-0186): a Home URL baked into the bundle. Unset: the app runs unconnected. */
  readonly VITE_OM_RELAY_URL?: string;
  /** https address of the one-click delivery-service setup that first run links to (ADR-0186). Unset: the page says setup is not ready yet. Not a test flag; a signed build may carry it. */
  readonly VITE_OM_RELAY_DEPLOY_URL?: string;
  /** Setup with a Cloudflare sign-in (ADR-0349): the installer's profile. All of client id, endpoints, scopes and release folder must be set (https), else the path is not offered. A signed build may carry them. */
  readonly VITE_OM_CF_OAUTH_CLIENT_ID?: string;
  readonly VITE_OM_CF_OAUTH_AUTHORIZE_URL?: string;
  readonly VITE_OM_CF_OAUTH_TOKEN_URL?: string;
  readonly VITE_OM_CF_OAUTH_REVOKE_URL?: string;
  readonly VITE_OM_CF_API_URL?: string;
  readonly VITE_OM_CF_OAUTH_SCOPES?: string;
  /** Help for calls (ADR-0381): the extra scopes the sign-in asks for. Unset: nothing is asked for, made or said. OM's OAuth client must list them first. */
  readonly VITE_OM_CF_OAUTH_CALLS_SCOPES?: string;
  /** Files on the Beacon (ADR-0425): the extra scopes that card's sign-in asks for. Unset: the card is not offered. */
  readonly VITE_OM_CF_OAUTH_STORAGE_SCOPES?: string;
  readonly VITE_OM_CF_CALLS_API_URL?: string;
  readonly VITE_OM_CF_CALLS_STUN?: string;
  readonly VITE_OM_RELAY_RELEASE_URL?: string;
  /** Google Drive as a place to keep files (ADR-0428): OM's public OAuth client and Google's endpoints. All four set (https), else Drive is not offered. */
  readonly VITE_OM_GOOGLE_CLIENT_ID?: string;
  readonly VITE_OM_GOOGLE_AUTHORIZE_URL?: string;
  readonly VITE_OM_GOOGLE_REVOKE_URL?: string;
  readonly VITE_OM_GOOGLE_API_URL?: string;
  /** "1" only for `pnpm build:relay-e2e`: allows a plain-http loopback Home URL. A production build refuses it. */
  readonly VITE_OM_ALLOW_LOOPBACK_RELAY?: string;
}

/** Compiled in by vite.config.ts: the digests of the two Core modules of this build (null when a module was not built). */
declare const __OM_WASM_MODULES__: unknown;
