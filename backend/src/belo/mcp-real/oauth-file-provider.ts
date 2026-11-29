import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

/**
 * Permisos mínimos del puente (saldo, transferencia por belotag y consulta) más `offline_access`
 * para el refresh token. El SDK pediría todos los `scopes_supported` del recurso (tarjetas, pagos, pix):
 * se acota la URL de autorización a esta lista.
 */
export const BELO_BRIDGE_SCOPES = [
  "account:read",
  "transactions:read",
  "transfers:read",
  "transfers:initiate",
  "offline_access",
].join(" ");

export const BELO_BALANCE_SCOPES = "account:read offline_access";

interface StoredOAuthState {
  client_information?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
}

export interface FileOAuthProviderOptions {
  /** `BELO_TOKEN_PATH`: ruta absoluta fuera del repo, validada en `loadEnvConfig`. */
  readonly tokenPath: string;
  /** `BELO_OAUTH_REDIRECT_URI`: loopback local. */
  readonly redirectUri: string;
  /** `BELO_OAUTH_CLIENT_ID` opcional: cliente público registrado a mano si el registro dinámico falla. */
  readonly clientId: string | null;
  /** Conexiones del panel: nunca solicitan permiso para enviar dinero. */
  readonly readOnly?: boolean;
}

/**
 * Proveedor OAuth del SDK MCP para el backend local. Guarda el cliente registrado y los tokens en
 * `BELO_TOKEN_PATH` con permisos 0600; el verificador PKCE y el `state` viven solo en memoria.
 * `redirectToAuthorization` no abre nada: deja la URL para que la app Padre se la muestre al titular.
 */
export class FileOAuthProvider implements OAuthClientProvider {
  private readonly options: FileOAuthProviderOptions;
  private verifier: string | null = null;
  private pendingState: string | null = null;
  private pendingAuthorizationUrl: URL | null = null;

  constructor(options: FileOAuthProviderOptions) {
    this.options = options;
  }

  get redirectUrl(): string {
    return this.options.redirectUri;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Belo Kids (local)",
      redirect_uris: [this.options.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      // El registro dinámico declara solo estos permisos; la URL de autorización se acota a la misma lista.
      scope: this.options.readOnly ? BELO_BALANCE_SCOPES : BELO_BRIDGE_SCOPES,
    };
  }

  state(): string {
    this.pendingState = randomBytes(16).toString("hex");
    return this.pendingState;
  }

  /** Valida el `state` del callback contra el último emitido; lo consume. */
  consumeState(received: string | undefined): boolean {
    const expected = this.pendingState;
    this.pendingState = null;
    return expected !== null && received === expected;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.options.clientId) {
      return { client_id: this.options.clientId };
    }
    return this.read().client_information;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    this.write({ ...this.read(), client_information: clientInformation });
  }

  tokens(): OAuthTokens | undefined {
    return this.read().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.write({ ...this.read(), tokens });
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    const narrowed = new URL(authorizationUrl);
    narrowed.searchParams.set("scope", this.options.readOnly ? BELO_BALANCE_SCOPES : BELO_BRIDGE_SCOPES);
    this.pendingAuthorizationUrl = narrowed;
  }

  /** URL de login de Belo pendiente, si la última conexión la pidió. */
  takeAuthorizationUrl(): URL | null {
    const url = this.pendingAuthorizationUrl;
    this.pendingAuthorizationUrl = null;
    return url;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    if (!this.verifier) {
      throw new Error("No hay verificador PKCE pendiente: inicie la conexión con Belo de nuevo.");
    }
    return this.verifier;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "verifier") {
      this.verifier = null;
      return;
    }
    if (scope === "discovery") {
      return;
    }
    const current = this.read();
    if (scope === "all") {
      this.write({});
    } else if (scope === "client") {
      this.write({ tokens: current.tokens });
    } else {
      this.write({ client_information: current.client_information });
    }
  }

  private read(): StoredOAuthState {
    if (!existsSync(this.options.tokenPath)) {
      return {};
    }
    return JSON.parse(readFileSync(this.options.tokenPath, "utf8")) as StoredOAuthState;
  }

  private write(state: StoredOAuthState): void {
    mkdirSync(path.dirname(this.options.tokenPath), { recursive: true, mode: 0o700 });
    // Temporal con nombre aleatorio y creación exclusiva: no sigue un enlace ni pisa un archivo existente.
    const tmp = `${this.options.tokenPath}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.options.tokenPath);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }
}
