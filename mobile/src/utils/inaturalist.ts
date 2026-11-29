import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system";
import * as ImageManipulator from "expo-image-manipulator";
import * as Linking from "expo-linking";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { createInaturalistObservation, exchangeInaturalistCode } from "../api";
import type { CaptureRecord } from "../types";
import { SF_COORDS } from "../config";

WebBrowser.maybeCompleteAuthSession();

const SESSION_KEY = "birdgo.inaturalist-session-v1";
const PENDING_KEY = "birdgo.inaturalist-pending-auth-v1";
const POSTED_KEY = "birdgo.inaturalist-posted-v1";
const CLIENT_ID = process.env.EXPO_PUBLIC_INAT_CLIENT_ID?.trim();

export interface InaturalistSession {
  accessToken: string;
  scope?: string;
  connectedAt: string;
}

async function readSecure(key: string): Promise<string | null> {
  return Platform.OS === "web" ? AsyncStorage.getItem(key) : SecureStore.getItemAsync(key);
}

async function writeSecure(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") await AsyncStorage.setItem(key, value);
  else await SecureStore.setItemAsync(key, value);
}

async function deleteSecure(key: string): Promise<void> {
  if (Platform.OS === "web") await AsyncStorage.removeItem(key);
  else await SecureStore.deleteItemAsync(key);
}

export function inaturalistConfigured(): boolean {
  return Boolean(CLIENT_ID);
}

export async function loadInaturalistSession(): Promise<InaturalistSession | undefined> {
  try {
    const raw = await readSecure(SESSION_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<InaturalistSession>;
    return typeof parsed.accessToken === "string" ? parsed as InaturalistSession : undefined;
  } catch {
    return undefined;
  }
}

export async function disconnectInaturalist(): Promise<void> {
  await deleteSecure(SESSION_KEY);
}

function randomVerifier(): string {
  return `${Crypto.randomUUID()}${Crypto.randomUUID()}${Crypto.randomUUID()}`.replace(/-/g, "");
}

function base64Url(value: string): string {
  return value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function redirectUri(): string {
  return Platform.OS === "web" && typeof window !== "undefined"
    ? `${window.location.origin}${window.location.pathname}`
    : Linking.createURL("inaturalist/callback");
}

function callbackParams(url: string): URLSearchParams {
  const query = url.includes("?") ? url.slice(url.indexOf("?") + 1).split("#")[0] : "";
  const hash = url.includes("#") ? url.slice(url.indexOf("#") + 1) : "";
  return new URLSearchParams(query || hash);
}

async function completeCallback(url: string): Promise<InaturalistSession | undefined> {
  if (!CLIENT_ID) throw new Error("iNaturalist connection is not configured.");
  const params = callbackParams(url);
  const code = params.get("code");
  const state = params.get("state");
  if (!code || !state) return undefined;
  const rawPending = await readSecure(PENDING_KEY);
  if (!rawPending) throw new Error("iNaturalist sign-in expired. Try connecting again.");
  const pending = JSON.parse(rawPending) as { state?: string; codeVerifier?: string; redirectUri?: string };
  if (pending.state !== state || !pending.codeVerifier || !pending.redirectUri) throw new Error("iNaturalist sign-in could not be verified. Try again.");
  const token = await exchangeInaturalistCode({
    clientId: CLIENT_ID,
    redirectUri: pending.redirectUri,
    code,
    codeVerifier: pending.codeVerifier,
  });
  const session = { accessToken: token.accessToken, scope: token.scope, connectedAt: new Date().toISOString() };
  await writeSecure(SESSION_KEY, JSON.stringify(session));
  await deleteSecure(PENDING_KEY);
  return session;
}

export async function completeInaturalistWebCallback(): Promise<InaturalistSession | undefined> {
  if (Platform.OS !== "web" || typeof window === "undefined") return undefined;
  const params = new URLSearchParams(window.location.search);
  if (!params.get("code") || !params.get("state")) return undefined;
  const url = window.location.href;
  params.delete("code");
  params.delete("state");
  const remaining = params.toString();
  const next = `${window.location.origin}${window.location.pathname}${remaining ? `?${remaining}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", next);
  return completeCallback(url);
}

export async function connectInaturalist(): Promise<InaturalistSession | undefined> {
  if (!CLIENT_ID) throw new Error("iNaturalist connection is not configured.");
  const codeVerifier = randomVerifier();
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, codeVerifier, { encoding: Crypto.CryptoEncoding.BASE64 });
  const state = Crypto.randomUUID();
  const callback = redirectUri();
  await writeSecure(PENDING_KEY, JSON.stringify({ state, codeVerifier, redirectUri: callback }));
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: callback,
    response_type: "code",
    code_challenge: base64Url(digest),
    code_challenge_method: "S256",
    state,
  });
  const url = `https://www.inaturalist.org/oauth/authorize?${params.toString()}`;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.location.assign(url);
    return undefined;
  }
  const result = await WebBrowser.openAuthSessionAsync(url, callback);
  return result.type === "success" ? completeCallback(result.url) : undefined;
}

async function readPostedMap(): Promise<Record<string, { observationId: number; url: string; postedAt: string; photoUploaded?: boolean }>> {
  try {
    const raw = await AsyncStorage.getItem(POSTED_KEY);
    const parsed = raw ? JSON.parse(raw) as Record<string, { observationId: number; url: string; postedAt: string; photoUploaded?: boolean }> : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function inaturalistPostForCapture(captureId: string): Promise<{ observationId: number; url: string; postedAt: string; photoUploaded?: boolean } | undefined> {
  return (await readPostedMap())[captureId];
}

async function readPhotoBase64(photoUri: string): Promise<string | undefined> {
  try {
    if (photoUri.startsWith("data:")) return photoUri.replace(/^data:image\/[^;]+;base64,/, "");
    if (Platform.OS === "web") {
      const response = await fetch(photoUri);
      if (!response.ok) return undefined;
      const blob = await response.blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(`${reader.result}`);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return dataUrl.replace(/^data:image\/[^;]+;base64,/, "");
    }
    const manipulated = await ImageManipulator.manipulateAsync(photoUri, [], { compress: 0.82, format: ImageManipulator.SaveFormat.JPEG, base64: true });
    return manipulated.base64;
  } catch {
    return undefined;
  }
}


export function hasReliableSightingLocation(capture: CaptureRecord): boolean {
  return Math.abs(capture.location.latitude - SF_COORDS.latitude) > 0.000001 || Math.abs(capture.location.longitude - SF_COORDS.longitude) > 0.000001;
}

export async function postCaptureToInaturalist(session: InaturalistSession, capture: CaptureRecord): Promise<{ observationId: number; url: string; photoUploaded: boolean }> {
  const existing = await inaturalistPostForCapture(capture.id);
  if (existing) return { ...existing, photoUploaded: existing.photoUploaded ?? false };
  if (!hasReliableSightingLocation(capture)) throw new Error("This observation does not have reliable device GPS, so it should not be posted as a community-science location.");
  const observedOn = capture.photoTakenAt ?? capture.timestamp;
  const timeCaveat = capture.photoTakenAt ? "" : " Original photo time was unavailable; the observation date uses the BirdGo save time."
  const result = await createInaturalistObservation({
    accessToken: session.accessToken,
    speciesGuess: capture.commonName,
    sciName: capture.sciName,
    observedOn,
    latitude: capture.location.latitude,
    longitude: capture.location.longitude,
    description: `Recorded from BirdGo. BirdGo ID source: ${capture.identificationSource ?? "unknown"}. Please confirm the community identification on iNaturalist.${timeCaveat}`,
    ...(capture.photoUri ? { photoBase64: await readPhotoBase64(capture.photoUri) } : {}),
  });
  const posted = { observationId: result.observationId, url: result.url, postedAt: new Date().toISOString(), photoUploaded: result.photoUploaded };
  const map = await readPostedMap();
  await AsyncStorage.setItem(POSTED_KEY, JSON.stringify({ ...map, [capture.id]: posted }));
  return result;
}
