import { API_BASE_URL } from "./config";
import type { BirdAbundance, BirdComparisonResult, CanonicalSpeciesResult, EbirdObservation, ChecklistNotes, HuntWeather, IdentificationResult, MultiplayerCaptureActivity, MultiplayerPresence, MultiplayerProfile, NearbyPlayer, SpeciesGuide } from "./types";

interface RawEbirdObservation {
  lat?: number;
  lng?: number;
  comName?: string;
  sciName?: string;
  speciesCode: string;
  locId?: string;
  locName?: string;
  obsDt?: string;
  obsValid?: boolean;
  obsReviewed?: boolean;
  locationPrivate?: boolean;
  howMany?: number;
  imageUrl?: string;
  audioUrl?: string;
  audioStartTime?: number;
  audioEndTime?: number;
  evidenceCount?: number;
  subId?: string;
  obsId?: string;
  source?: string;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  let body: T & { error?: string };
  try {
    body = (await response.json()) as T & { error?: string };
  } catch {
    throw new Error("BirdGo multiplayer server is unavailable right now. Try again shortly.");
  }
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
}

export function fetchRecentBirds(latitude: number, longitude: number): Promise<EbirdObservation[]> {
  return request<RawEbirdObservation[]>(`/api/birds/recent?lat=${latitude}&lng=${longitude}&dist=15&back=2`)
    .then((observations) => observations.flatMap((observation) => mapObservation(observation)));
}

export function fetchBirdAbundance(latitude: number, longitude: number): Promise<BirdAbundance[]> {
  return request<BirdAbundance[]>(`/api/birds/abundance?lat=${latitude}&lng=${longitude}&dist=15`);
}

export function fetchNotableBirds(latitude: number, longitude: number): Promise<EbirdObservation[]> {
  return request<RawEbirdObservation[]>(`/api/birds/notable?lat=${latitude}&lng=${longitude}&dist=25&detail=simple`)
    .then((observations) => observations.flatMap((observation) => mapObservation(observation, true)));
}

function mapObservation(raw: RawEbirdObservation, isNotable = false): EbirdObservation[] {
  if (typeof raw.lat !== "number" || typeof raw.lng !== "number") return [];
  return [{
    latitude: raw.lat,
    longitude: raw.lng,
    speciesCode: raw.speciesCode,
    comName: raw.comName,
    sciName: raw.sciName,
    locId: raw.locId,
    locName: raw.locName,
    obsDt: raw.obsDt,
    obsValid: raw.obsValid,
    obsReviewed: raw.obsReviewed,
    locationPrivate: raw.locationPrivate,
    howMany: raw.howMany,
    imageUrl: raw.imageUrl,
    audioUrl: raw.audioUrl,
    audioStartTime: raw.audioStartTime,
    audioEndTime: raw.audioEndTime,
    evidenceCount: raw.evidenceCount,
    subId: raw.subId,
    obsId: raw.obsId,
    source: raw.source,
    ...(isNotable ? { isNotable: true } : {}),
  }];
}

export function identifyBird(imageBase64: string, hints: string[]): Promise<IdentificationResult> {
  return request("/api/identify", {
    method: "POST",
    body: JSON.stringify({ imageBase64, hints }),
  });
}

export function compareBirdIdentification(input: { imageBase64: string; currentName: string; proposedName: string; hints?: string[] }): Promise<BirdComparisonResult> {
  return request("/api/identify/compare", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function canonicalizeSpecies(items: Array<{ speciesCode?: string; comName?: string; commonName?: string; sciName?: string | null }>): Promise<CanonicalSpeciesResult[]> {
  return request("/api/species/canonical", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
}

export function fetchMultiplayerStatus(): Promise<{ enabled: boolean }> {
  return request("/api/multiplayer/status");
}

export interface MultiplayerCredentials {
  secret: string;
  accessToken?: string;
}

function multiplayerRequest<T>(path: string, credentials: MultiplayerCredentials, body?: unknown, method?: "POST" | "DELETE"): Promise<T> {
  return request<T>(path, {
    method: method ?? (body === undefined ? "GET" : "PUT"),
    headers: {
      Authorization: `Bearer ${credentials.secret}`,
      ...(credentials.accessToken ? { "x-birdgo-auth": credentials.accessToken } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export interface MultiplayerProfileInput {
  displayName: string;
  avatarColor: string;
  accentColor: string;
  accessory: string;
  avatarImage?: string | null;
  bio?: string | null;
  sharePresence: boolean;
  shareActivity: boolean;
}

export function saveMultiplayerProfile(credentials: MultiplayerCredentials, input: MultiplayerProfileInput): Promise<{ playerId: string; profile: MultiplayerProfile }> {
  return multiplayerRequest("/api/multiplayer/profile", credentials, input);
}

export function updateMultiplayerPresence(credentials: MultiplayerCredentials, input: { latitude: number; longitude: number; visible: boolean }): Promise<{ presence?: MultiplayerPresence }> {
  return multiplayerRequest("/api/multiplayer/presence", credentials, input);
}

export function shareMultiplayerActivity(credentials: MultiplayerCredentials, input: { speciesCode: string; comName: string; sciName?: string; capturedAt: string; latitude: number; longitude: number }): Promise<{ activity?: MultiplayerCaptureActivity }> {
  return multiplayerRequest("/api/multiplayer/activity", credentials, input);
}

export interface MultiplayerBlockedPlayer {
  playerId: string;
  displayName?: string;
  avatarColor?: string;
  accentColor?: string;
  accessory?: string;
  avatarImage?: string;
  bio?: string;
  recentCapture?: MultiplayerCaptureActivity;
  recentCaptures?: MultiplayerCaptureActivity[];
}

export function setMultiplayerBlock(credentials: MultiplayerCredentials, targetPlayerId: string, blocked: boolean): Promise<{ ok: boolean }> {
  return multiplayerRequest("/api/multiplayer/block", credentials, { targetPlayerId, blocked });
}

export function fetchMultiplayerBlocks(credentials: MultiplayerCredentials): Promise<{ blocks: MultiplayerBlockedPlayer[] }> {
  return multiplayerRequest("/api/multiplayer/blocks", credentials);
}

export function fetchNearbyPlayers(credentials: MultiplayerCredentials, latitude: number, longitude: number): Promise<{ players: NearbyPlayer[] }> {
  return multiplayerRequest(`/api/multiplayer/nearby?lat=${latitude}&lng=${longitude}&radiusKm=2`, credentials);
}

export function fetchMultiplayerAccount(credentials: MultiplayerCredentials): Promise<{ authenticated: boolean; playerId: string; account?: unknown; profile?: MultiplayerProfile }> {
  return multiplayerRequest("/api/multiplayer/account", credentials);
}

export function deleteMultiplayerAccount(credentials: MultiplayerCredentials): Promise<{ ok: boolean }> {
  return multiplayerRequest("/api/multiplayer/account", credentials, undefined, "DELETE");
}

export function linkMultiplayerAccount(credentials: MultiplayerCredentials): Promise<{ authenticated: boolean; migratedGuest: boolean; account: { playerId: string }; profile: MultiplayerProfile }> {
  return multiplayerRequest("/api/multiplayer/auth/link", credentials, {}, "POST");
}

export interface MultiplayerInvite {
  code: string;
  inviterPlayerId: string;
  status: "pending" | "redeemed" | "rewarded" | "expired";
  redeemedByPlayerId?: string;
  createdAt: string;
  expiresAt: string;
}

export interface MultiplayerSocialState {
  friends: MultiplayerBlockedPlayer[];
  rewards: string[];
  pendingInvite?: MultiplayerInvite;
}

export function createMultiplayerInvite(credentials: MultiplayerCredentials): Promise<{ invite: MultiplayerInvite }> {
  return multiplayerRequest("/api/multiplayer/invites", credentials, {}, "POST");
}

export function redeemMultiplayerInvite(credentials: MultiplayerCredentials, code: string): Promise<{ invite: MultiplayerInvite }> {
  return multiplayerRequest("/api/multiplayer/invites/redeem", credentials, { code }, "POST");
}

export function activateMultiplayerInvite(credentials: MultiplayerCredentials): Promise<{ ok: boolean }> {
  return multiplayerRequest("/api/multiplayer/invites/activate", credentials, {}, "POST");
}

export function fetchMultiplayerSocial(credentials: MultiplayerCredentials): Promise<MultiplayerSocialState> {
  return multiplayerRequest("/api/multiplayer/social", credentials);
}

export function fetchChecklistNotes(subId: string, speciesCode: string): Promise<ChecklistNotes> {
  return request(`/api/checklist-notes?subId=${encodeURIComponent(subId)}&speciesCode=${encodeURIComponent(speciesCode)}`);
}

export function fetchHuntWeather(latitude: number, longitude: number): Promise<HuntWeather> {
  return request(`/api/weather?lat=${latitude}&lng=${longitude}`);
}

export function fetchSpeciesGuide(input: { sciName?: string | null; commonName?: string | null }): Promise<SpeciesGuide> {
  const params = new URLSearchParams();
  if (input.sciName?.trim()) params.set("sciName", input.sciName.trim());
  if (input.commonName?.trim()) params.set("commonName", input.commonName.trim());
  return request(`/api/species/guide?${params.toString()}`);
}

export function exchangeInaturalistCode(input: { clientId: string; redirectUri: string; code: string; codeVerifier: string }): Promise<{ accessToken: string; scope?: string }> {
  return request("/api/integrations/inaturalist/token", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function createInaturalistObservation(input: { accessToken: string; speciesGuess: string; sciName?: string | null; observedOn: string; latitude: number; longitude: number; description?: string; photoBase64?: string }): Promise<{ observationId: number; photoUploaded: boolean; url: string }> {
  return request("/api/integrations/inaturalist/observations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
