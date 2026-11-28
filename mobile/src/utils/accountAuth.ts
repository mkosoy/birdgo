import { Platform } from "react-native";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { activateMultiplayerInvite, fetchMultiplayerAccount, linkMultiplayerAccount } from "../api";
import { loadMultiplayerSettings, multiplayerSecret, resetMultiplayerSecret, saveMultiplayerSettings } from "../store/multiplayer";
import { saveTrainerProfile } from "../store/trainer";
import { clearMultiplayerAccountSession, loadMultiplayerAccountSession, saveMultiplayerAccountSession, type MultiplayerAccountSession } from "../store/accountAuth";
import { supabaseAuthConfigured, supabaseClient } from "./supabaseClient";

WebBrowser.maybeCompleteAuthSession();

function sessionFromSupabase(session: { access_token: string; refresh_token?: string; expires_at?: number; user?: { id: string; email?: string } }): MultiplayerAccountSession | undefined {
  if (!session.user?.id || !session.access_token) return undefined;
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt: session.expires_at,
    userId: session.user.id,
    email: session.user.email,
  };
}

export function accountSignInConfigured(): boolean {
  return supabaseAuthConfigured();
}

export async function initializeMultiplayerAccount(): Promise<MultiplayerAccountSession | undefined> {
  if (!supabaseAuthConfigured()) {
    const stored = await loadMultiplayerAccountSession();
    return stored && !stored.playerId ? persistLinkedSession(stored).catch(() => stored) : stored;
  }
  const client = supabaseClient();
  const { data } = await client.auth.getSession().catch(() => ({ data: { session: null } }));
  let session = data.session ? sessionFromSupabase(data.session) : undefined;
  if (session) session = await persistLinkedSession(session);
  client.auth.onAuthStateChange((_event, nextSession) => {
    const mapped = nextSession ? sessionFromSupabase(nextSession) : undefined;
    if (mapped) void persistLinkedSession(mapped);
  });
  return session ?? loadMultiplayerAccountSession();
}

async function hydrateAccountProfile(profile: { displayName?: string; avatarColor?: string; accentColor?: string; accessory?: "none" | "cap" | "visor" | "hood"; avatarImage?: string; bio?: string; sharePresence?: boolean; shareActivity?: boolean } | undefined): Promise<void> {
  if (!profile) return;
  await saveTrainerProfile({
    name: profile.displayName ?? "Trainer",
    avatarColor: profile.avatarColor ?? "#2f8ee8",
    accentColor: profile.accentColor ?? "#ffffff",
    accessory: profile.accessory ?? "cap",
    ...(profile.avatarImage ? { avatarImage: profile.avatarImage } : {}),
    ...(profile.bio ? { bio: profile.bio } : {}),
  });
  const settings = await loadMultiplayerSettings();
  await saveMultiplayerSettings({
    ...settings,
    ...(typeof profile.sharePresence === "boolean" ? { sharePresence: profile.sharePresence } : {}),
    ...(typeof profile.shareActivity === "boolean" ? { shareActivity: profile.shareActivity } : {}),
  });
}

async function persistLinkedSession(session: MultiplayerAccountSession): Promise<MultiplayerAccountSession> {
  let linkedPlayerId = session.playerId;
  if (!linkedPlayerId) linkedPlayerId = await linkGuestMultiplayerProfile(session.accessToken).catch(() => undefined);
  const enriched = { ...session, ...(linkedPlayerId ? { playerId: linkedPlayerId } : {}) };
  if (linkedPlayerId) {
    const secret = await multiplayerSecret();
    const account = await fetchMultiplayerAccount({ secret, accessToken: session.accessToken }).catch(() => undefined);
    await hydrateAccountProfile(account?.profile).catch(() => undefined);
  }
  await saveMultiplayerAccountSession(enriched);
  return enriched;
}

export async function getMultiplayerAccessToken(): Promise<string | undefined> {
  if (supabaseAuthConfigured()) {
    const { data } = await supabaseClient().auth.getSession().catch(() => ({ data: { session: null } }));
    const session = data.session ? sessionFromSupabase(data.session) : undefined;
    if (session?.accessToken) {
      void saveMultiplayerAccountSession(session);
      return session.accessToken;
    }
  }
  return (await loadMultiplayerAccountSession())?.accessToken;
}

function authRedirectUrl(): string {
  return Platform.OS === "web" && typeof window !== "undefined"
    ? `${window.location.origin}${window.location.pathname}`
    : Linking.createURL("auth/callback");
}

function paramsFromCallback(url: string): URLSearchParams {
  const hash = url.includes("#") ? url.slice(url.indexOf("#") + 1) : "";
  const query = url.includes("?") ? url.slice(url.indexOf("?") + 1).split("#")[0] : "";
  return new URLSearchParams(hash || query);
}

export async function signInWithProvider(provider: "google" | "apple"): Promise<MultiplayerAccountSession | undefined> {
  if (!supabaseAuthConfigured()) throw new Error("Account sign-in is not configured yet.");
  const client = supabaseClient();
  const redirectTo = authRedirectUrl();
  if (Platform.OS === "web") {
    await client.auth.signInWithOAuth({ provider, options: { redirectTo } });
    return undefined;
  }
  const { data, error } = await client.auth.signInWithOAuth({
    provider,
    options: { redirectTo, skipBrowserRedirect: true },
  });
  if (error || !data.url) throw new Error(error?.message ?? "Could not start sign-in.");
  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type !== "success") return undefined;
  const params = paramsFromCallback(result.url);
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  let sessionData;
  if (accessToken && refreshToken) {
    sessionData = await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  } else if (params.get("code")) {
    sessionData = await client.auth.exchangeCodeForSession(params.get("code") ?? "");
  }
  const session = sessionData?.data.session ? sessionFromSupabase(sessionData.data.session) : undefined;
  if (!session) throw new Error("Sign-in finished without a usable account session.");
  await saveMultiplayerAccountSession(session);
  await linkGuestMultiplayerProfile(session.accessToken).catch(() => undefined);
  return session;
}

export async function linkGuestMultiplayerProfile(accessToken?: string): Promise<string | undefined> {
  const session = accessToken ? { accessToken } : await loadMultiplayerAccountSession();
  if (!session?.accessToken) return undefined;
  const secret = await multiplayerSecret();
  const result = await linkMultiplayerAccount({ secret, accessToken: session.accessToken });
  await hydrateAccountProfile(result.profile).catch(() => undefined);
  const existing = await loadMultiplayerAccountSession();
  if (existing) await saveMultiplayerAccountSession({ ...existing, playerId: result.account.playerId });
  return result.account.playerId;
}

export async function activateMultiplayerInviteReward(): Promise<void> {
  const accessToken = await getMultiplayerAccessToken();
  if (!accessToken) return;
  const secret = await multiplayerSecret();
  await activateMultiplayerInvite({ secret, accessToken });
}

export async function getLinkedMultiplayerAccessToken(): Promise<string | undefined> {
  const [stored, accessToken] = await Promise.all([loadMultiplayerAccountSession(), getMultiplayerAccessToken()]);
  return stored?.playerId ? accessToken : undefined;
}

export async function signOutMultiplayerAccount(): Promise<void> {
  if (supabaseAuthConfigured()) await supabaseClient().auth.signOut().catch(() => undefined);
  await clearMultiplayerAccountSession();
  await resetMultiplayerSecret().catch(() => undefined);
}
