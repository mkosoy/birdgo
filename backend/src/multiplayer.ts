import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

export interface MultiplayerProfile {
  playerId: string;
  displayName: string;
  avatarColor: string;
  accentColor: string;
  accessory: "none" | "cap" | "visor" | "hood";
  avatarImage?: string;
  bio?: string;
  sharePresence: boolean;
  shareActivity: boolean;
  updatedAt: string;
}

export interface MultiplayerCaptureActivity {
  speciesCode: string;
  comName: string;
  sciName?: string;
  capturedAt: string;
  latitude: number;
  longitude: number;
  precisionMeters: number;
}

export interface MultiplayerPresence {
  playerId: string;
  latitude: number;
  longitude: number;
  precisionMeters: number;
  lastSeenAt: string;
}

export interface NearbyPlayer {
  profile: Omit<MultiplayerProfile, "sharePresence" | "shareActivity">;
  presence: MultiplayerPresence;
  recentCapture?: MultiplayerCaptureActivity;
  recentCaptures?: MultiplayerCaptureActivity[];
}

interface MultiplayerLocalStore {
  profiles: Record<string, MultiplayerProfile>;
  presence: Record<string, MultiplayerPresence>;
  activity: Record<string, MultiplayerCaptureActivity | MultiplayerCaptureActivity[]>;
  blocks: Record<string, string[]>;
  blockedBy: Record<string, string[]>;
}

export interface MultiplayerProfileInput {
  displayName?: unknown;
  avatarColor?: unknown;
  accentColor?: unknown;
  accessory?: unknown;
  avatarImage?: unknown;
  bio?: unknown;
  sharePresence?: unknown;
  shareActivity?: unknown;
}

const PRESENCE_TTL_MS = 3 * 60 * 1000;
const PRESENCE_PRECISION_METERS = 250;
const ACTIVITY_PRECISION_METERS = 1000;
const AVATAR_MAX_CHARS = 120_000;
const validColors = new Set(["#2f8ee8", "#2f7d5b", "#7d64f2", "#d97941", "#c94f7c", "#263d78"]);
const validAccentColors = new Set(["#ffffff", "#ffd766", "#72e7ff", "#65d184", "#f0a6c1", "#d7ccff"]);
const validAccessories = new Set(["none", "cap", "visor", "hood"]);

function localStoreFile(): string | undefined {
  return process.env.MULTIPLAYER_LOCAL_FILE;
}

function kvUrl(): string | undefined {
  return process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
}

function kvToken(): string | undefined {
  return process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
}

async function upstashCommand<T>(command: unknown[]): Promise<T> {
  const url = kvUrl();
  const token = kvToken();
  if (!url || !token) throw new Error("Multiplayer storage is not configured.");
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error(`Multiplayer storage request failed with ${response.status}.`);
  const body = await response.json() as { result?: T; error?: string };
  if (body.error) throw new Error(body.error);
  return body.result as T;
}

async function readLocalStore(): Promise<MultiplayerLocalStore> {
  const file = localStoreFile();
  if (!file) return { profiles: {}, presence: {}, activity: {}, blocks: {}, blockedBy: {} };
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<MultiplayerLocalStore>;
    return { profiles: parsed.profiles ?? {}, presence: parsed.presence ?? {}, activity: parsed.activity ?? {}, blocks: parsed.blocks ?? {}, blockedBy: parsed.blockedBy ?? {} };
  } catch {
    return { profiles: {}, presence: {}, activity: {}, blocks: {}, blockedBy: {} };
  }
}

async function writeLocalStore(store: MultiplayerLocalStore): Promise<void> {
  const file = localStoreFile();
  if (!file) throw new Error("Multiplayer storage is not configured.");
  await writeFile(file, JSON.stringify(store), "utf8");
}

let localWriteQueue: Promise<unknown> = Promise.resolve();

function enqueueLocalWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = localWriteQueue.then(operation, operation);
  localWriteQueue = result.catch(() => undefined);
  return result;
}

export function multiplayerStorageConfigured(): boolean {
  return Boolean(localStoreFile() || (kvUrl() && kvToken()));
}

export function playerIdFromSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex").slice(0, 32);
}

function profileKey(playerId: string): string {
  return `birdgo:multiplayer:profile:${playerId}`;
}

function presenceKey(playerId: string): string {
  return `birdgo:multiplayer:presence:${playerId}`;
}

function activityKey(playerId: string): string {
  return `birdgo:multiplayer:activity:${playerId}`;
}

function blocksKey(playerId: string): string {
  return `birdgo:multiplayer:blocks:${playerId}`;
}

function blockedByKey(playerId: string): string {
  return `birdgo:multiplayer:blocked-by:${playerId}`;
}

const geoKey = "birdgo:multiplayer:geo";

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, maxLength) : undefined;
}

export function validAvatarImage(value: unknown): value is string {
  return typeof value === "string" && value.length <= AVATAR_MAX_CHARS && /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}

function cleanAvatar(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return validAvatarImage(value) ? value : undefined;
}

function coarseCoordinate(value: number, precisionMeters: number): number {
  const degrees = precisionMeters / 111_320;
  return Math.round(value / degrees) * degrees;
}

function parseJson<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function publicProfile(profile: MultiplayerProfile): NearbyPlayer["profile"] {
  const { sharePresence: _sharePresence, shareActivity: _shareActivity, ...visible } = profile;
  return visible;
}

function activePresence(presence: MultiplayerPresence | undefined, now = Date.now()): presence is MultiplayerPresence {
  return Boolean(presence && now - Date.parse(presence.lastSeenAt) <= PRESENCE_TTL_MS);
}

export function sanitizeProfileInput(playerId: string, input: MultiplayerProfileInput, existing?: MultiplayerProfile): MultiplayerProfile {
  const displayName = cleanText(input.displayName, 24) ?? existing?.displayName ?? "Birder";
  const avatarColor = validColors.has(input.avatarColor as string) ? input.avatarColor as string : existing?.avatarColor ?? "#2f8ee8";
  const accentColor = validAccentColors.has(input.accentColor as string) ? input.accentColor as string : existing?.accentColor ?? "#ffffff";
  const accessory = validAccessories.has(input.accessory as string) ? input.accessory as MultiplayerProfile["accessory"] : existing?.accessory ?? "cap";
  const avatarImage = input.avatarImage === null ? undefined : cleanAvatar(input.avatarImage) ?? existing?.avatarImage;
  const bio = input.bio === null ? undefined : cleanText(input.bio, 120) ?? existing?.bio;
  return {
    playerId,
    displayName,
    avatarColor,
    accentColor,
    accessory,
    avatarImage,
    bio,
    sharePresence: typeof input.sharePresence === "boolean" ? input.sharePresence : existing?.sharePresence ?? true,
    shareActivity: typeof input.shareActivity === "boolean" ? input.shareActivity : existing?.shareActivity ?? true,
    updatedAt: new Date().toISOString(),
  };
}

export async function readProfile(playerId: string): Promise<MultiplayerProfile | undefined> {
  if (!/^[a-f0-9]{32}$/.test(playerId)) return undefined;
  if (localStoreFile()) return (await readLocalStore()).profiles[playerId];
  return parseJson<MultiplayerProfile>(await upstashCommand<string | null>(["GET", profileKey(playerId)]));
}

async function deletePresence(playerId: string): Promise<void> {
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      delete store.presence[playerId];
      await writeLocalStore(store);
    });
    return;
  }
  await upstashCommand(["DEL", presenceKey(playerId)]);
  await upstashCommand(["ZREM", geoKey, playerId]);
}

async function deleteActivity(playerId: string): Promise<void> {
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      delete store.activity[playerId];
      await writeLocalStore(store);
    });
    return;
  }
  await upstashCommand(["DEL", activityKey(playerId)]);
}

export async function writeProfile(secret: string, input: MultiplayerProfileInput): Promise<MultiplayerProfile> {
  const playerId = playerIdFromSecret(secret);
  const existing = await readProfile(playerId);
  const profile = sanitizeProfileInput(playerId, input, existing);
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.profiles[playerId] = profile;
      await writeLocalStore(store);
    });
  } else {
    await upstashCommand(["SET", profileKey(playerId), JSON.stringify(profile)]);
  }
  if (!profile.sharePresence) await deletePresence(playerId);
  if (!profile.shareActivity) await deleteActivity(playerId);
  return profile;
}

export async function writePresence(secret: string, latitude: number, longitude: number, visible: boolean): Promise<MultiplayerPresence | undefined> {
  const playerId = playerIdFromSecret(secret);
  const profile = await readProfile(playerId);
  if (!profile) throw new Error("Profile is required before sharing presence.");
  if (!visible || !profile.sharePresence) {
    await deletePresence(playerId);
    return undefined;
  }
  const presence: MultiplayerPresence = {
    playerId,
    latitude: coarseCoordinate(latitude, PRESENCE_PRECISION_METERS),
    longitude: coarseCoordinate(longitude, PRESENCE_PRECISION_METERS),
    precisionMeters: PRESENCE_PRECISION_METERS,
    lastSeenAt: new Date().toISOString(),
  };
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.presence[playerId] = presence;
      await writeLocalStore(store);
    });
    return presence;
  }
  await upstashCommand(["SET", presenceKey(playerId), JSON.stringify(presence)]);
  await upstashCommand(["GEOADD", geoKey, presence.longitude, presence.latitude, playerId]);
  return presence;
}

function normalizeActivities(value: MultiplayerCaptureActivity | MultiplayerCaptureActivity[] | undefined): MultiplayerCaptureActivity[] {
  const entries = Array.isArray(value) ? value : value ? [value] : [];
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  return entries.filter((entry) => entry && typeof entry.comName === "string" && Date.parse(entry.capturedAt) >= cutoff).slice(0, 5);
}

export async function writeActivity(secret: string, input: { speciesCode?: unknown; comName?: unknown; sciName?: unknown; capturedAt?: unknown; latitude?: unknown; longitude?: unknown }): Promise<MultiplayerCaptureActivity | undefined> {
  const playerId = playerIdFromSecret(secret);
  const profile = await readProfile(playerId);
  if (!profile) throw new Error("Profile is required before sharing activity.");
  if (!profile.shareActivity) {
    await deleteActivity(playerId);
    return undefined;
  }
  const speciesCode = cleanText(input.speciesCode, 24);
  const comName = cleanText(input.comName, 80);
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  const capturedAtMs = Date.parse(typeof input.capturedAt === "string" ? input.capturedAt : "");
  if (!speciesCode || !comName || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || !Number.isFinite(capturedAtMs)) {
    throw new Error("Valid species, time, and coordinates are required.");
  }
  const activity: MultiplayerCaptureActivity = {
    speciesCode,
    comName,
    sciName: cleanText(input.sciName, 100),
    capturedAt: new Date(capturedAtMs).toISOString(),
    latitude: coarseCoordinate(latitude, ACTIVITY_PRECISION_METERS),
    longitude: coarseCoordinate(longitude, ACTIVITY_PRECISION_METERS),
    precisionMeters: ACTIVITY_PRECISION_METERS,
  };
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.activity[playerId] = [activity, ...normalizeActivities(store.activity[playerId])].slice(0, 5);
      await writeLocalStore(store);
    });
    return activity;
  }
  const existing = normalizeActivities(parseJson<MultiplayerCaptureActivity | MultiplayerCaptureActivity[]>(await upstashCommand<string | null>(["GET", activityKey(playerId)])));
  await upstashCommand(["SET", activityKey(playerId), JSON.stringify([activity, ...existing].slice(0, 5))]);
  return activity;
}

export async function readActivities(playerId: string): Promise<MultiplayerCaptureActivity[]> {
  if (localStoreFile()) return normalizeActivities((await readLocalStore()).activity[playerId]);
  return normalizeActivities(parseJson<MultiplayerCaptureActivity | MultiplayerCaptureActivity[]>(await upstashCommand<string | null>(["GET", activityKey(playerId)])));
}

export async function readActivity(playerId: string): Promise<MultiplayerCaptureActivity | undefined> {
  return (await readActivities(playerId))[0];
}

function uniqueIds(value: unknown): string[] {
  return Array.isArray(value) ? Array.from(new Set(value.filter((entry): entry is string => typeof entry === "string" && /^[a-f0-9]{32}$/.test(entry)))).slice(0, 100) : [];
}

export async function readBlockRelations(playerId: string): Promise<{ blocked: string[]; blockedBy: string[] }> {
  if (!/^[a-f0-9]{32}$/.test(playerId)) return { blocked: [], blockedBy: [] };
  if (localStoreFile()) {
    const store = await readLocalStore();
    return { blocked: uniqueIds(store.blocks[playerId]), blockedBy: uniqueIds(store.blockedBy[playerId]) };
  }
  const [blocked, blockedBy] = await Promise.all([
    upstashCommand<string | null>(["GET", blocksKey(playerId)]),
    upstashCommand<string | null>(["GET", blockedByKey(playerId)]),
  ]);
  return { blocked: uniqueIds(parseJson<unknown>(blocked)), blockedBy: uniqueIds(parseJson<unknown>(blockedBy)) };
}

export async function writeBlock(secret: string, targetPlayerId: string, blocked: boolean): Promise<void> {
  const playerId = playerIdFromSecret(secret);
  if (!/^[a-f0-9]{32}$/.test(targetPlayerId) || targetPlayerId === playerId) throw new Error("A valid target player is required.");
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      const outgoing = new Set(uniqueIds(store.blocks[playerId]));
      const incoming = new Set(uniqueIds(store.blockedBy[targetPlayerId]));
      if (blocked) {
        outgoing.add(targetPlayerId);
        incoming.add(playerId);
      } else {
        outgoing.delete(targetPlayerId);
        incoming.delete(playerId);
      }
      store.blocks[playerId] = Array.from(outgoing);
      store.blockedBy[targetPlayerId] = Array.from(incoming);
      await writeLocalStore(store);
    });
    return;
  }
  const [rawOutgoing, rawIncoming] = await Promise.all([
    upstashCommand<string | null>(["GET", blocksKey(playerId)]),
    upstashCommand<string | null>(["GET", blockedByKey(targetPlayerId)]),
  ]);
  const outgoing = new Set(uniqueIds(parseJson<unknown>(rawOutgoing)));
  const incoming = new Set(uniqueIds(parseJson<unknown>(rawIncoming)));
  if (blocked) {
    outgoing.add(targetPlayerId);
    incoming.add(playerId);
  } else {
    outgoing.delete(targetPlayerId);
    incoming.delete(playerId);
  }
  await Promise.all([
    upstashCommand(["SET", blocksKey(playerId), JSON.stringify(Array.from(outgoing))]),
    upstashCommand(["SET", blockedByKey(targetPlayerId), JSON.stringify(Array.from(incoming))]),
  ]);
}

export async function readBlockedPlayers(secret: string): Promise<Array<{ playerId: string; displayName?: string; avatarColor?: string; accentColor?: string; accessory?: MultiplayerProfile["accessory"]; avatarImage?: string; bio?: string }>> {
  const playerId = playerIdFromSecret(secret);
  const { blocked } = await readBlockRelations(playerId);
  const players = [];
  for (const targetPlayerId of blocked.slice(0, 30)) {
    const profile = await readProfile(targetPlayerId);
    players.push(profile ? { playerId: targetPlayerId, displayName: profile.displayName, avatarColor: profile.avatarColor, accentColor: profile.accentColor, accessory: profile.accessory, avatarImage: profile.avatarImage, bio: profile.bio } : { playerId: targetPlayerId });
  }
  return players;
}

function distanceSqKm(latitude: number, longitude: number, presence: MultiplayerPresence): number {
  const latDelta = presence.latitude - latitude;
  const lngDelta = (presence.longitude - longitude) * Math.cos(latitude * Math.PI / 180);
  return (latDelta * 111.32) ** 2 + (lngDelta * 111.32) ** 2;
}

export async function readNearbyPlayers(latitude: number, longitude: number, radiusKm = 2, limit = 30): Promise<NearbyPlayer[]> {
  const now = Date.now();
  const boundedRadius = Math.max(0.25, Math.min(5, radiusKm));
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  if (localStoreFile()) {
    const store = await readLocalStore();
    return Object.values(store.presence)
      .filter((presence) => activePresence(presence, now) && distanceSqKm(latitude, longitude, presence) <= boundedRadius * boundedRadius)
      .sort((a, b) => distanceSqKm(latitude, longitude, a) - distanceSqKm(latitude, longitude, b))
      .slice(0, boundedLimit)
      .flatMap((presence) => {
        const profile = store.profiles[presence.playerId];
        const recentCaptures = profile?.shareActivity ? normalizeActivities(store.activity[presence.playerId]) : [];
        return profile?.sharePresence ? [{ profile: publicProfile(profile), presence, recentCapture: recentCaptures[0], recentCaptures }] : [];
      });
  }
  const members = await upstashCommand<string[]>(["GEOSEARCH", geoKey, "FROMLONLAT", longitude, latitude, "BYRADIUS", boundedRadius, "km", "ASC", "COUNT", boundedLimit]);
  const players: NearbyPlayer[] = [];
  for (const playerId of members.slice(0, boundedLimit)) {
    const presence = parseJson<MultiplayerPresence>(await upstashCommand<string | null>(["GET", presenceKey(playerId)]));
    if (!activePresence(presence, now)) {
      await upstashCommand(["ZREM", geoKey, playerId]).catch(() => undefined);
      continue;
    }
    const profile = await readProfile(playerId);
    if (!profile?.sharePresence) {
      await upstashCommand(["ZREM", geoKey, playerId]).catch(() => undefined);
      continue;
    }
    const recentCaptures = profile.shareActivity ? await readActivities(playerId) : [];
    players.push({ profile: publicProfile(profile), presence, recentCapture: recentCaptures[0], recentCaptures });
  }
  return players;
}
