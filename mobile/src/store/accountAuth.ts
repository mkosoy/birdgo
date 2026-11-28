import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const ACCOUNT_SESSION_KEY = "birdgo.multiplayer-account-session-v1";

export interface MultiplayerAccountSession {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  userId: string;
  email?: string;
  playerId?: string;
}

async function readRaw(): Promise<string | null> {
  return Platform.OS === "web" ? AsyncStorage.getItem(ACCOUNT_SESSION_KEY) : SecureStore.getItemAsync(ACCOUNT_SESSION_KEY);
}

async function writeRaw(value: string): Promise<void> {
  if (Platform.OS === "web") await AsyncStorage.setItem(ACCOUNT_SESSION_KEY, value);
  else await SecureStore.setItemAsync(ACCOUNT_SESSION_KEY, value);
}

export async function saveMultiplayerAccountSession(session: MultiplayerAccountSession): Promise<void> {
  await writeRaw(JSON.stringify(session));
}

export async function loadMultiplayerAccountSession(): Promise<MultiplayerAccountSession | undefined> {
  try {
    const raw = await readRaw();
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<MultiplayerAccountSession>;
    return typeof parsed.accessToken === "string" && typeof parsed.userId === "string" ? parsed as MultiplayerAccountSession : undefined;
  } catch {
    return undefined;
  }
}

export async function clearMultiplayerAccountSession(): Promise<void> {
  if (Platform.OS === "web") await AsyncStorage.removeItem(ACCOUNT_SESSION_KEY);
  else await SecureStore.deleteItemAsync(ACCOUNT_SESSION_KEY);
}
