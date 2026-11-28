import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";

const MULTIPLAYER_SECRET_KEY = "birdgo.multiplayer-secret-v1";
const MULTIPLAYER_SETTINGS_KEY = "birdgo.multiplayer-settings-v1";
const PENDING_INVITE_KEY = "birdgo.pending-invite-v1";

export interface MultiplayerSettings {
  sharePresence: boolean;
  shareActivity: boolean;
  noticeAcknowledged: boolean;
}

export const defaultMultiplayerSettings: MultiplayerSettings = {
  sharePresence: true,
  shareActivity: true,
  noticeAcknowledged: false,
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function multiplayerSecret(): Promise<string> {
  const existing = await AsyncStorage.getItem(MULTIPLAYER_SECRET_KEY);
  if (existing && /^[A-Za-z0-9_-]{43}$/.test(existing)) return existing;
  const created = bytesToBase64Url(await Crypto.getRandomBytesAsync(32));
  await AsyncStorage.setItem(MULTIPLAYER_SECRET_KEY, created);
  return created;
}

export async function savePendingInviteCode(code: string): Promise<void> {
  if (/^[A-Za-z0-9_-]{8,32}$/.test(code)) await AsyncStorage.setItem(PENDING_INVITE_KEY, code);
}

export async function loadPendingInviteCode(): Promise<string | undefined> {
  const code = await AsyncStorage.getItem(PENDING_INVITE_KEY);
  return code && /^[A-Za-z0-9_-]{8,32}$/.test(code) ? code : undefined;
}

export async function clearPendingInviteCode(): Promise<void> {
  await AsyncStorage.removeItem(PENDING_INVITE_KEY);
}

export async function resetMultiplayerSecret(): Promise<string> {
  await AsyncStorage.removeItem(MULTIPLAYER_SECRET_KEY);
  return multiplayerSecret();
}

export async function loadMultiplayerSettings(): Promise<MultiplayerSettings> {
  const raw = await AsyncStorage.getItem(MULTIPLAYER_SETTINGS_KEY);
  if (!raw) return defaultMultiplayerSettings;
  try {
    const parsed = JSON.parse(raw) as Partial<MultiplayerSettings>;
    return {
      sharePresence: typeof parsed.sharePresence === "boolean" ? parsed.sharePresence : true,
      shareActivity: typeof parsed.shareActivity === "boolean" ? parsed.shareActivity : true,
      noticeAcknowledged: Boolean(parsed.noticeAcknowledged),
    };
  } catch {
    return defaultMultiplayerSettings;
  }
}

export async function saveMultiplayerSettings(settings: MultiplayerSettings): Promise<void> {
  await AsyncStorage.setItem(MULTIPLAYER_SETTINGS_KEY, JSON.stringify(settings));
}
