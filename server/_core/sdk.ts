import { AXIOS_TIMEOUT_MS, COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import axios, { type AxiosInstance } from "axios";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { ENV } from "./env";
import type {
  ExchangeTokenRequest,
  ExchangeTokenResponse,
  GetUserInfoResponse,
  GetUserInfoWithJwtRequest,
  GetUserInfoWithJwtResponse,
} from "./types/manusTypes";
// Utility function
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
  isTeamMember?: boolean;
  /** Restricted staff login: events + runsheets only, no money or settings. */
  isStaff?: boolean;
  /** The extra login (users row) this session was issued to, when it isn't
   *  the owner's own — re-checked on every request so deleting the login
   *  ends the session. */
  loginId?: number;
  /** The team member a team-access-link session belongs to — re-checked on
   *  every request (removed or deactivated → signed out) and their role
   *  decides what they can do. */
  teamMemberId?: number;
  /** Signed in with the authenticator app code too (two-step sign-in). A
   *  session without it is refused for anyone who has two-step on or must
   *  use it (server/auth/twoStep.ts). */
  mfa?: boolean;
};

/** Sessions signed before logins and team links were re-checked carry no
 *  version; they're refused so a removed login can't keep an old cookie. */
export const SESSION_VERSION = 2;

const EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
const GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
const GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;

class OAuthService {
  constructor(private client: ReturnType<typeof axios.create>) {
    if (ENV.oAuthServerUrl) {
      console.log("[OAuth] Initialized with baseURL:", ENV.oAuthServerUrl);
    } else {
      // OAuth is optional — the app's primary login path is the local
      // password endpoint (/api/auth/local-login). Only complain loudly if
      // OAuth is actually invoked (see getTokenByCode / getUserInfo below).
      console.log("[OAuth] OAUTH_SERVER_URL not set — OAuth login disabled, using local password auth only.");
    }
  }

  private decodeState(state: string): string {
    const redirectUri = atob(state);
    return redirectUri;
  }

  async getTokenByCode(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    const payload: ExchangeTokenRequest = {
      clientId: ENV.appId,
      grantType: "authorization_code",
      code,
      redirectUri: this.decodeState(state),
    };

    const { data } = await this.client.post<ExchangeTokenResponse>(
      EXCHANGE_TOKEN_PATH,
      payload
    );

    return data;
  }

  async getUserInfoByToken(
    token: ExchangeTokenResponse
  ): Promise<GetUserInfoResponse> {
    const { data } = await this.client.post<GetUserInfoResponse>(
      GET_USER_INFO_PATH,
      {
        accessToken: token.accessToken,
      }
    );

    return data;
  }
}

const createOAuthHttpClient = (): AxiosInstance =>
  axios.create({
    baseURL: ENV.oAuthServerUrl,
    timeout: AXIOS_TIMEOUT_MS,
  });

class SDKServer {
  private readonly client: AxiosInstance;
  private readonly oauthService: OAuthService;

  constructor(client: AxiosInstance = createOAuthHttpClient()) {
    this.client = client;
    this.oauthService = new OAuthService(this.client);
  }

  private deriveLoginMethod(
    platforms: unknown,
    fallback: string | null | undefined
  ): string | null {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set<string>(
      platforms.filter((p): p is string => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (
      set.has("REGISTERED_PLATFORM_MICROSOFT") ||
      set.has("REGISTERED_PLATFORM_AZURE")
    )
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }

  /**
   * Exchange OAuth authorization code for access token
   * @example
   * const tokenResponse = await sdk.exchangeCodeForToken(code, state);
   */
  async exchangeCodeForToken(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    return this.oauthService.getTokenByCode(code, state);
  }

  /**
   * Get user information using access token
   * @example
   * const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
   */
  async getUserInfo(accessToken: string): Promise<GetUserInfoResponse> {
    const data = await this.oauthService.getUserInfoByToken({
      accessToken,
    } as ExchangeTokenResponse);
    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoResponse;
  }

  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) {
      return new Map<string, string>();
    }

    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }

  private getSessionSecret() {
    const secret = ENV.cookieSecret;
    return new TextEncoder().encode(secret);
  }

  /**
   * Create a session token for a Manus user openId
   * @example
   * const sessionToken = await sdk.createSessionToken(userInfo.openId);
   */
  async createSessionToken(
    openId: string,
    options: { expiresInMs?: number; name?: string } = {}
  ): Promise<string> {
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || "",
      },
      options
    );
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number } = {}
  ): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret();

    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name,
      ...(payload.isTeamMember ? { isTeamMember: true } : {}),
      ...(payload.isStaff ? { isStaff: true } : {}),
      ...(payload.loginId ? { loginId: payload.loginId } : {}),
      ...(payload.teamMemberId ? { teamMemberId: payload.teamMemberId } : {}),
      ...(payload.mfa ? { mfa: true } : {}),
      sv: SESSION_VERSION,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<{ openId: string; appId: string; name: string; isTeamMember: boolean; isStaff: boolean; loginId: number | null; teamMemberId: number | null; sv: number | null; mfa: boolean; iat: number | null; exp: number | null } | null> {
    if (!cookieValue) {
      console.warn("[Auth] Missing session cookie");
      return null;
    }

    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
      });
      const { openId, appId, name, isTeamMember, isStaff, loginId, teamMemberId, sv, mfa, iat, exp } = payload as Record<string, unknown>;

      if (
        !isNonEmptyString(openId) ||
        !isNonEmptyString(appId) ||
        !isNonEmptyString(name)
      ) {
        console.warn("[Auth] Session payload missing required fields");
        return null;
      }

      return {
        openId,
        appId,
        name,
        isTeamMember: isTeamMember === true,
        isStaff: isStaff === true,
        loginId: typeof loginId === "number" ? loginId : null,
        teamMemberId: typeof teamMemberId === "number" ? teamMemberId : null,
        sv: typeof sv === "number" ? sv : null,
        mfa: mfa === true,
        iat: typeof iat === "number" ? iat : null,
        exp: typeof exp === "number" ? exp : null,
      };
    } catch (error) {
      console.warn("[Auth] Session verification failed", String(error));
      return null;
    }
  }

  async getUserInfoWithJwt(
    jwtToken: string
  ): Promise<GetUserInfoWithJwtResponse> {
    const payload: GetUserInfoWithJwtRequest = {
      jwtToken,
      projectId: ENV.appId,
    };

    const { data } = await this.client.post<GetUserInfoWithJwtResponse>(
      GET_USER_INFO_WITH_JWT_PATH,
      payload
    );

    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoWithJwtResponse;
  }

  async authenticateRequest(req: Request): Promise<User> {
    return (await this.authenticateWithAccess(req)).user;
  }

  /**
   * The signed-in user plus what this session may do. Extra logins and
   * team-access links are looked up on every request, so removing one (or
   * changing a team member's role) takes effect immediately instead of when
   * the cookie expires. Throws when the session is no longer valid.
   */
  async authenticateWithAccess(req: Request): Promise<{ user: User; access: SessionAccess }> {
    // Regular authentication flow
    const cookies = this.parseCookies(req.headers.cookie);
    const sessionCookie = cookies.get(COOKIE_NAME);
    const session = await this.verifySession(sessionCookie);

    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }
    if (session.sv !== SESSION_VERSION) {
      throw ForbiddenError("Session from before logins were re-checked — sign in again");
    }
    let access: SessionAccess = {
      isStaff: session.isStaff,
      isTeamMember: session.isTeamMember,
      loginId: session.loginId,
      teamMemberId: session.teamMemberId,
      teamRole: null,
    };

    const sessionUserId = session.openId;
    const signedInAt = new Date();
    let user: User | undefined;
    try {
      user = await db.getUserByOpenId(sessionUserId);
    } catch (err) {
      console.warn("[Auth] getUserByOpenId failed:", err);
      user = undefined;
    }

    // Local-admin (and other local-* synthetic accounts) work even without
    // a database connection. This lets the password-only owner flow run on
    // localhost dev without DATABASE_URL configured. Never where a database
    // is configured: there a failed lookup must not skip two-step sign-in.
    if (!user && sessionUserId.startsWith("local-") && !process.env.DATABASE_URL) {
      return { user: {
        id: 0,
        openId: sessionUserId,
        name: session.name ?? "Admin",
        email: null,
        loginMethod: "local",
        role: "admin",
        workspaceOwnerId: null,
        passwordHash: null,
        lastSignedIn: signedInAt,
        createdAt: signedInAt,
        updatedAt: signedInAt,
      } as unknown as User, access };
    }

    // If user not in DB, try to sync from OAuth (non-local accounts only)
    if (!user) {
      try {
        const userInfo = await this.getUserInfoWithJwt(sessionCookie ?? "");
        await db.upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: signedInAt,
        });
        user = await db.getUserByOpenId(userInfo.openId);
      } catch (error) {
        console.error("[Auth] Failed to sync user from OAuth:", error);
        throw ForbiddenError("Failed to sync user info");
      }
    }

    if (!user) {
      throw ForbiddenError("User not found");
    }

    access = await this.checkSessionAccess(user, access);
    // Two-step sign-in, and "sign out everywhere" (server/auth/twoStep.ts).
    const { enforceTwoStep } = await import("../auth/twoStep");
    await enforceTwoStep(user, access, { mfa: session.mfa, iat: session.iat });

    // Best-effort last-seen update — don't fail auth if it errors.
    try {
      await db.upsertUser({
        openId: user.openId,
        lastSignedIn: signedInAt,
      });
    } catch (err) {
      console.warn("[Auth] lastSignedIn update failed:", err);
    }

    return { user, access };
  }

  /** Re-check an extra login or team link against the database. */
  private async checkSessionAccess(owner: User, access: SessionAccess): Promise<SessionAccess> {
    // Restricted sessions signed without the id they belong to can't be
    // checked, so they're not accepted.
    if (access.isTeamMember && !access.teamMemberId) throw ForbiddenError("Team link session — open your link again");
    if (access.isStaff && !access.loginId && !access.teamMemberId) throw ForbiddenError("Staff session — sign in again");
    if (!access.loginId && !access.teamMemberId) return access;
    const conn = await db.getDb();
    if (!conn) throw ForbiddenError("Can't check this login right now");
    const { users, teamMembers } = await import("../../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    if (access.loginId) {
      const [login] = await conn.select({ id: users.id, workspaceOwnerId: users.workspaceOwnerId, isStaff: users.isStaff, passwordHash: users.passwordHash, sessionsValidAfter: users.sessionsValidAfter })
        .from(users).where(eq(users.id, access.loginId)).limit(1);
      if (!login || login.workspaceOwnerId !== owner.id || !login.passwordHash) throw ForbiddenError("This login has been removed");
      // The login's current setting decides, not what it was when signed in.
      return { ...access, isStaff: login.isStaff === true, sessionsValidAfter: login.sessionsValidAfter ?? null };
    }
    const [member] = await conn.select({ id: teamMembers.id, ownerId: teamMembers.ownerId, isActive: teamMembers.isActive, role: teamMembers.role, sessionsValidAfter: teamMembers.sessionsValidAfter })
      .from(teamMembers).where(eq(teamMembers.id, access.teamMemberId!)).limit(1);
    if (!member || !member.isActive || member.ownerId !== owner.id) throw ForbiddenError("This team link has been removed");
    const teamRole = (member.role ?? "staff").toLowerCase();
    // A team member set up as Staff gets the staff login's restrictions.
    return { ...access, isTeamMember: true, isStaff: teamRole === "staff", teamRole, sessionsValidAfter: member.sessionsValidAfter ?? null };
  }
}

export type SessionAccess = {
  isStaff: boolean;
  isTeamMember: boolean;
  loginId: number | null;
  teamMemberId: number | null;
  /** staff | manager | admin, for a team-link session. */
  teamRole: string | null;
  /** The extra login's or team link's own "sign out everywhere" time (the
   *  owner's is on the owner row). */
  sessionsValidAfter?: Date | null;
};

export const sdk = new SDKServer();
