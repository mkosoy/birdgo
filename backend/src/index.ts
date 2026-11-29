import cors from "cors";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import {
  deduplicateObservations,
  filterRecentLocalObservations,
  ebirdGet,
  EbirdError,
  isSpeciesObservation,
  type EbirdObservation,
} from "./ebird.js";
import { fetchInatBirdAbundance, fetchInatBirds, fetchSpeciesReferenceImage } from "./inaturalist.js";
import { compareBirdIdentification, identifyBird, type BirdIdProvider } from "./birdId.js";
import { canonicalizeSpecies, type SpeciesIdentityInput } from "./taxonomy.js";
import { fetchSpeciesGuide } from "./speciesGuide.js";
import { readSyncRecord, syncKeyFromSecret, syncStorageConfigured, writeSyncRecordIfRevision } from "./sync.js";
import { fetchBirdweatherDetections } from "./birdweather.js";
import { fetchHuntWeather } from "./weather.js";
import { fetchChecklistNotes } from "./checklistNotes.js";
import { multiplayerStorageConfigured, migrateGuestProfile, writeAccount, createMultiplayerInvite, redeemMultiplayerInvite, activateInviteReward, readMultiplayerSocial, readFriendIds, deleteMultiplayerAccountData, playerIdFromAuthUser, playerIdFromSecret, readAccountLink, readActivities, readBlockedPlayersForPlayer, readBlockRelations, readNearbyPlayers, readProfile, writeActivityForPlayer, writeBlockForPlayers, writePresenceForPlayer, writeProfileForPlayer, validAvatarImage } from "./multiplayer.js";
import { authenticateMultiplayerUser, deleteMultiplayerAuthUser, type MultiplayerAuthUser } from "./multiplayerAuth.js";
import { createInaturalistObservation, exchangeInaturalistCode } from "./inaturalistIntegration.js";

dotenv.config();
export const app = express();
if (process.env.VERCEL) app.set("trust proxy", 1);
const port = Number(process.env.PORT ?? 4000);
const token = process.env.EBIRD_API_TOKEN;
const configuredProvider = process.env.BIRD_ID_PROVIDER;
const configuredProviderIsValid =
  configuredProvider === "openai" ||
  configuredProvider === "huggingface" ||
  configuredProvider === "gemini" ||
  configuredProvider === "heuristic";
const provider: BirdIdProvider = configuredProviderIsValid
  ? configuredProvider as BirdIdProvider
  : process.env.GEMINI_API_KEY
    ? "gemini"
    : process.env.HUGGINGFACE_API_KEY
      ? "huggingface"
      : process.env.OPENAI_API_KEY
        ? "openai"
        : "heuristic";
const openAiIdentificationEnabled = provider === "openai" || process.env.BIRD_ID_OPENAI_FALLBACK === "true";
const openAiIdentificationKey = openAiIdentificationEnabled ? process.env.OPENAI_API_KEY : undefined;
app.use(cors());
app.use(express.json({ limit: "15mb" }));
app.use((request, _response, next) => {
  console.info(`${request.method} ${request.path}`);
  next();
});

let taxonomyCache: { expiresAt: number; data: unknown } | undefined;

function queryNumber(request: Request, key: string, fallback: number): number {
  const value = Number(request.query[key]);
  return Number.isFinite(value) ? value : fallback;
}

function distanceScore(latitude: number, longitude: number, observation: EbirdObservation): number {
  if (typeof observation.lat !== "number" || typeof observation.lng !== "number") return Number.POSITIVE_INFINITY;
  const latDelta = observation.lat - latitude;
  const lngDelta = (observation.lng - longitude) * Math.cos(latitude * Math.PI / 180);
  return latDelta * latDelta + lngDelta * lngDelta;
}

const OBSERVATION_CACHE_TTL_MS = 2 * 60 * 1000;
const OBSERVATION_CACHE_MAX_ENTRIES = 100;
const observationCache = new Map<string, { expiresAt: number; value: unknown }>();
const observationInflight = new Map<string, Promise<unknown>>();

function observationCacheKey(parts: (string | number)[]): string {
  return parts.map((part) => `${part}`).join(":");
}

function readObservationCache<T>(key: string): T | undefined {
  const entry = observationCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    observationCache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function writeObservationCache(key: string, value: unknown): void {
  if (observationCache.size >= OBSERVATION_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [entryKey, entry] of observationCache) {
      if (entry.expiresAt <= now) observationCache.delete(entryKey);
    }
    if (observationCache.size >= OBSERVATION_CACHE_MAX_ENTRIES) observationCache.delete(observationCache.keys().next().value as string);
  }
  observationCache.set(key, { value, expiresAt: Date.now() + OBSERVATION_CACHE_TTL_MS });
}

async function cachedObservationRequest<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cached = readObservationCache<T>(key);
  if (cached !== undefined) return cached;
  const pending = observationInflight.get(key);
  if (pending) return pending as Promise<T>;
  const request = load().then((value) => {
    writeObservationCache(key, value);
    return value;
  }).finally(() => observationInflight.delete(key));
  observationInflight.set(key, request);
  return request;
}

function handleEbirdError(error: unknown, response: Response): void {
  if (error instanceof EbirdError) {
    response.status(error.status).json({ error: error.message, status: error.status });
  } else {
    console.error(error);
    response.status(502).json({ error: "Unable to reach eBird", status: 502 });
  }
}

app.get("/api/health", (_request, response) => response.json({
  status: "ok",
  birdIdentification: {
    provider,
    explicitProvider: configuredProviderIsValid,
    configuredKeys: {
      gemini: Boolean(process.env.GEMINI_API_KEY),
      huggingface: Boolean(process.env.HUGGINGFACE_API_KEY),
      openai: Boolean(process.env.OPENAI_API_KEY),
    },
  },
}));

const IDENTIFY_RATE_WINDOW_MS = 10 * 60 * 1000;
const IDENTIFY_RATE_LIMIT = 30;
const identifyRequests = new Map<string, { count: number; resetAt: number }>();

function identifyRateLimited(request: Request): boolean {
  const ip = request.ip || request.socket.remoteAddress || "unknown";
  const now = Date.now();
  if (identifyRequests.size > 1000) {
    for (const [key, entry] of identifyRequests) {
      if (entry.resetAt <= now) identifyRequests.delete(key);
    }
  }
  const current = identifyRequests.get(ip);
  if (!current || current.resetAt <= now) {
    identifyRequests.set(ip, { count: 1, resetAt: now + IDENTIFY_RATE_WINDOW_MS });
    return false;
  }
  current.count += 1;
  return current.count > IDENTIFY_RATE_LIMIT;
}

async function fetchRecentEbirdObservations(lat: number, lng: number, dist: number, back: number): Promise<EbirdObservation[]> {
  const key = observationCacheKey(["ebird-recent", lat, lng, dist, back]);
  return cachedObservationRequest(key, () => ebirdGet<EbirdObservation[]>(
    `/data/obs/geo/recent?lat=${lat}&lng=${lng}&dist=${dist}&back=${back}`,
    token,
  ));
}

async function fetchRecentInatObservations(lat: number, lng: number, dist: number, back: number): Promise<EbirdObservation[]> {
  const key = observationCacheKey(["inat-recent", lat, lng, dist, back]);
  return cachedObservationRequest(key, () => fetchInatBirds(lat, lng, dist, back));
}

async function fetchRecentBirdweatherDetections(lat: number, lng: number, dist: number): Promise<EbirdObservation[]> {
  const key = observationCacheKey(["birdweather-recent", lat, lng, dist]);
  return cachedObservationRequest(key, () => fetchBirdweatherDetections(lat, lng, dist));
}

async function fetchNotableEbirdObservations(lat: number, lng: number, dist: number, detail: string, back: number): Promise<EbirdObservation[]> {
  const key = observationCacheKey(["ebird-notable", lat, lng, dist, detail, back]);
  return cachedObservationRequest(key, () => ebirdGet<EbirdObservation[]>(
    `/data/obs/geo/recent/notable?lat=${lat}&lng=${lng}&dist=${dist}&detail=${encodeURIComponent(detail)}&back=${back}`,
    token,
  ));
}

app.get("/api/birds/recent", async (request, response) => {
  const lat = queryNumber(request, "lat", 37.7749);
  const lng = queryNumber(request, "lng", -122.4194);
  const dist = queryNumber(request, "dist", 15);
  const back = queryNumber(request, "back", 14);
  try {
    const [ebirdResult, inatResult, birdweatherResult] = await Promise.allSettled([
      fetchRecentEbirdObservations(lat, lng, dist, back),
      fetchRecentInatObservations(lat, lng, dist, back),
      fetchRecentBirdweatherDetections(lat, lng, dist),
    ]);
    if (ebirdResult.status === "rejected" && inatResult.status === "rejected" && birdweatherResult.status === "rejected") {
      handleEbirdError(ebirdResult.reason, response);
      return;
    }
    if (ebirdResult.status === "rejected") console.warn("eBird recent observations unavailable", ebirdResult.reason);
    if (inatResult.status === "rejected") console.warn("iNaturalist observations unavailable", inatResult.reason);
    if (birdweatherResult.status === "rejected") console.warn("BirdWeather detections unavailable", birdweatherResult.reason);
    const ebirdObservations = ebirdResult.status === "fulfilled"
      ? ebirdResult.value.filter(isSpeciesObservation).map((observation) => ({ ...observation, source: observation.source ?? "ebird" }))
      : [];
    const inatObservations = inatResult.status === "fulfilled" ? inatResult.value : [];
    const birdweatherObservations = birdweatherResult.status === "fulfilled" ? birdweatherResult.value : [];
    response.json([...deduplicateObservations(ebirdObservations), ...inatObservations, ...birdweatherObservations]);
  } catch (error) {
    handleEbirdError(error, response);
  }
});

app.get("/api/birds/abundance", async (request, response) => {
  const lat = queryNumber(request, "lat", 37.7749);
  const lng = queryNumber(request, "lng", -122.4194);
  const dist = queryNumber(request, "dist", 15);
  try {
    response.json(await fetchInatBirdAbundance(lat, lng, dist));
  } catch (error) {
    handleEbirdError(error, response);
  }
});

app.get("/api/birds/notable", async (request, response) => {
  const lat = queryNumber(request, "lat", 37.7749);
  const lng = queryNumber(request, "lng", -122.4194);
  const dist = queryNumber(request, "dist", 25);
  const detail = typeof request.query.detail === "string" ? request.query.detail : "full";
  const back = queryNumber(request, "back", 3);
  try {
    const observations = await fetchNotableEbirdObservations(lat, lng, dist, detail, back);
    const deduplicated = deduplicateObservations(filterRecentLocalObservations(observations));
    deduplicated.sort((left, right) => distanceScore(lat, lng, left) - distanceScore(lat, lng, right));
    response.json(deduplicated);
  } catch (error) {
    handleEbirdError(error, response);
  }
});



const CHECKLIST_NOTES_PER_IP_LIMIT = 12;
const CHECKLIST_NOTES_GLOBAL_LIMIT = 200;
const CHECKLIST_NOTES_WINDOW_MS = 60 * 60 * 1000;
const checklistNotesRequests = new Map<string, number[]>();
let checklistNotesGlobalRequests: number[] = [];

function pruneTimestamps(values: number[], now: number): number[] {
  return values.filter((value) => now - value < CHECKLIST_NOTES_WINDOW_MS);
}

function checklistNotesRateLimited(ip: string): boolean {
  const now = Date.now();
  checklistNotesGlobalRequests = pruneTimestamps(checklistNotesGlobalRequests, now);
  const ipRequests = pruneTimestamps(checklistNotesRequests.get(ip) ?? [], now);
  if (ipRequests.length) checklistNotesRequests.set(ip, ipRequests);
  else checklistNotesRequests.delete(ip);
  if (ipRequests.length >= CHECKLIST_NOTES_PER_IP_LIMIT || checklistNotesGlobalRequests.length >= CHECKLIST_NOTES_GLOBAL_LIMIT) return true;
  ipRequests.push(now);
  checklistNotesGlobalRequests.push(now);
  checklistNotesRequests.set(ip, ipRequests);
  return false;
}

app.get("/api/checklist-notes", async (request, response) => {
  const subId = typeof request.query.subId === "string" ? request.query.subId.trim() : "";
  const speciesCode = typeof request.query.speciesCode === "string" ? request.query.speciesCode.trim() : "";
  if (!/^S\d{6,}$/.test(subId) || !/^[a-z0-9]{4,12}$/i.test(speciesCode)) {
    response.status(400).json({ error: "Valid subId and speciesCode are required", status: 400 });
    return;
  }
  if (checklistNotesRateLimited(request.ip ?? "unknown")) {
    response.status(429).json({ error: "Too many checklist note requests", status: 429 });
    return;
  }
  try {
    response.json(await fetchChecklistNotes(subId, speciesCode, token));
  } catch (error) {
    handleEbirdError(error, response);
  }
});

app.get("/api/weather", async (request, response) => {
  const latitude = Number(request.query.lat);
  const longitude = Number(request.query.lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    response.status(400).json({ error: "Valid lat and lng are required", status: 400 });
    return;
  }
  try {
    response.json(await fetchHuntWeather(latitude, longitude));
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to reach weather service", status: 502 });
  }
});

app.get("/api/species/guide", async (request, response) => {
  const sciName = typeof request.query.sciName === "string" ? request.query.sciName.trim().slice(0, 160) : undefined;
  const commonName = typeof request.query.commonName === "string" ? request.query.commonName.trim().slice(0, 160) : undefined;
  if (!sciName && !commonName) {
    response.status(400).json({ error: "sciName or commonName is required", status: 400 });
    return;
  }
  try {
    response.json(await fetchSpeciesGuide(sciName || undefined, commonName || undefined));
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to load species guide", status: 502 });
  }
});

app.get("/api/taxonomy", async (request, response) => {
  const species = typeof request.query.species === "string" ? request.query.species : undefined;
  try {
    if (!species && taxonomyCache && taxonomyCache.expiresAt > Date.now()) {
      response.json(taxonomyCache.data);
      return;
    }
    const path = `/ref/taxonomy/ebird?fmt=json${species ? `&species=${encodeURIComponent(species)}` : ""}`;
    const data = await ebirdGet<unknown>(path, token);
    if (!species) taxonomyCache = { data, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
    response.json(data);
  } catch (error) {
    handleEbirdError(error, response);
  }
});

app.post("/api/species/canonical", async (request, response) => {
  const items = (request.body as { items?: unknown })?.items;
  if (!Array.isArray(items)) {
    response.status(400).json({ error: "items array is required", status: 400 });
    return;
  }
  try {
    response.json(await canonicalizeSpecies(items as SpeciesIdentityInput[], token));
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Species canonicalization failed", status: 502 });
  }
});

const SYNC_RATE_WINDOW_MS = 10 * 60 * 1000;
const SYNC_RATE_LIMIT = 120;
const SYNC_PAYLOAD_MAX_CHARS = 900_000;
const syncRequests = new Map<string, { count: number; resetAt: number }>();

function syncRateLimited(request: Request): boolean {
  const ip = request.ip || request.socket.remoteAddress || "unknown";
  const now = Date.now();
  if (syncRequests.size > 1000) {
    for (const [key, entry] of syncRequests) {
      if (entry.resetAt <= now) syncRequests.delete(key);
    }
  }
  const current = syncRequests.get(ip);
  if (!current || current.resetAt <= now) {
    syncRequests.set(ip, { count: 1, resetAt: now + SYNC_RATE_WINDOW_MS });
    return false;
  }
  current.count += 1;
  return current.count > SYNC_RATE_LIMIT;
}

function syncSecret(request: Request): string | undefined {
  const header = request.header("authorization");
  const secret = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  return secret && /^[A-Za-z0-9_-]{32,128}$/.test(secret) ? secret : undefined;
}

app.get("/api/sync/status", (_request, response) => {
  response.json({ enabled: syncStorageConfigured() });
});

app.get("/api/sync", async (request, response) => {
  if (syncRateLimited(request)) {
    response.status(429).json({ error: "Too many sync requests. Try again shortly.", status: 429 });
    return;
  }
  const secret = syncSecret(request);
  if (!secret) {
    response.status(401).json({ error: "A valid sync key is required.", status: 401 });
    return;
  }
  if (!syncStorageConfigured()) {
    response.status(503).json({ error: "Cloud sync storage is not configured.", status: 503 });
    return;
  }
  const revisionRaw = typeof request.query.revision === "string" ? Number(request.query.revision) : undefined;
  if (revisionRaw !== undefined && (!Number.isInteger(revisionRaw) || revisionRaw < 1)) {
    response.status(400).json({ error: "revision must be a positive integer.", status: 400 });
    return;
  }
  try {
    const record = await readSyncRecord(syncKeyFromSecret(secret), revisionRaw);
    if (!record) {
      response.status(404).json({ error: "No cloud backup exists for this sync key.", status: 404 });
      return;
    }
    response.json(record);
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Cloud sync read failed.", status: 502 });
  }
});

app.put("/api/sync", async (request, response) => {
  if (syncRateLimited(request)) {
    response.status(429).json({ error: "Too many sync requests. Try again shortly.", status: 429 });
    return;
  }
  const secret = syncSecret(request);
  if (!secret) {
    response.status(401).json({ error: "A valid sync key is required.", status: 401 });
    return;
  }
  if (!syncStorageConfigured()) {
    response.status(503).json({ error: "Cloud sync storage is not configured.", status: 503 });
    return;
  }
  const body = request.body as { payload?: unknown; expectedRevision?: unknown };
  if (typeof body.payload !== "string" || !body.payload) {
    response.status(400).json({ error: "payload is required.", status: 400 });
    return;
  }
  if (body.payload.length > SYNC_PAYLOAD_MAX_CHARS) {
    response.status(413).json({ error: "Sync payload is too large.", status: 413 });
    return;
  }
  if (!Number.isInteger(body.expectedRevision) || Number(body.expectedRevision) < 0) {
    response.status(400).json({ error: "expectedRevision must be a non-negative integer.", status: 400 });
    return;
  }
  try {
    const key = syncKeyFromSecret(secret);
    const result = await writeSyncRecordIfRevision(key, body.payload, Number(body.expectedRevision));
    if (result.status === "conflict") {
      response.status(409).json({ error: "Cloud backup changed on another device.", status: 409, currentRevision: result.currentRevision });
      return;
    }
    response.json(result.record);
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Cloud sync write failed.", status: 502 });
  }
});


const MULTIPLAYER_RATE_WINDOW_MS = 60 * 60 * 1000;
const MULTIPLAYER_RATE_LIMIT = 300;
const multiplayerRequests = new Map<string, { count: number; resetAt: number }>();

function multiplayerRateLimited(request: Request): boolean {
  const ip = request.ip || request.socket.remoteAddress || "unknown";
  const now = Date.now();
  if (multiplayerRequests.size > 1000) {
    for (const [key, entry] of multiplayerRequests) {
      if (entry.resetAt <= now) multiplayerRequests.delete(key);
    }
  }
  const current = multiplayerRequests.get(ip);
  if (!current || current.resetAt <= now) {
    multiplayerRequests.set(ip, { count: 1, resetAt: now + MULTIPLAYER_RATE_WINDOW_MS });
    return false;
  }
  current.count += 1;
  return current.count > MULTIPLAYER_RATE_LIMIT;
}

function multiplayerSecret(request: Request): string | undefined {
  return syncSecret(request);
}

interface MultiplayerIdentity {
  playerId: string;
  secret?: string;
  authUser?: MultiplayerAuthUser;
}

class MultiplayerIdentityError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function resolveMultiplayerIdentity(request: Request): Promise<MultiplayerIdentity> {
  const authToken = request.header("x-birdgo-auth")?.trim();
  if (authToken) {
    const authUser = await authenticateMultiplayerUser(authToken);
    if (!authUser) throw new MultiplayerIdentityError("A valid account session is required.", 401);
    return { playerId: playerIdFromAuthUser(authUser.id), authUser };
  }
  const secret = multiplayerSecret(request);
  if (!secret) throw new MultiplayerIdentityError("A valid multiplayer key is required.", 401);
  const playerId = playerIdFromSecret(secret);
  const migrated = await readAccountLink(playerId).catch((error) => {
    throw new MultiplayerIdentityError(error instanceof Error ? error.message : "Unable to verify account migration.", 502);
  });
  if (migrated) throw new MultiplayerIdentityError("This guest profile has been migrated. Sign in to continue multiplayer.", 409);
  if (process.env.MULTIPLAYER_REQUIRE_ACCOUNT === "true") throw new MultiplayerIdentityError("Sign in is required for multiplayer.", 403);
  return { playerId, secret };
}

function sendMultiplayerIdentityError(response: Response, error: unknown): void {
  const status = error instanceof MultiplayerIdentityError ? error.status : 502;
  const message = error instanceof Error ? error.message : "Unable to verify multiplayer identity.";
  response.status(status).json({ error: message, status });
}

function multiplayerStorageUnavailable(response: Response): boolean {
  if (multiplayerStorageConfigured()) return false;
  response.status(503).json({ error: "Multiplayer storage is not configured.", status: 503 });
  return true;
}

app.get("/api/multiplayer/status", (_request, response) => {
  response.json({ enabled: multiplayerStorageConfigured() });
});

app.get("/api/multiplayer/account", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const authToken = request.header("x-birdgo-auth")?.trim();
  const authUser = authToken ? await authenticateMultiplayerUser(authToken) : undefined;
  if (!authUser) {
    response.status(401).json({ error: "A valid account session is required.", status: 401 });
    return;
  }
  try {
    const account = await writeAccount(authUser.id, authUser.email);
    const profile = await readProfile(account.playerId);
    response.json({ authenticated: true, playerId: account.playerId, account, profile });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to load multiplayer account.", status: 502 });
  }
});

app.delete("/api/multiplayer/account", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const authToken = request.header("x-birdgo-auth")?.trim();
  const authUser = authToken ? await authenticateMultiplayerUser(authToken) : undefined;
  if (!authUser) {
    response.status(401).json({ error: "A valid account session is required.", status: 401 });
    return;
  }
  try {
    const account = await writeAccount(authUser.id, authUser.email);
    await deleteMultiplayerAccountData(account.authUserId, account.playerId);
    await deleteMultiplayerAuthUser(account.authUserId);
    response.json({ ok: true });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: error instanceof Error ? error.message : "Unable to delete multiplayer account.", status: 502 });
  }
});

app.post("/api/multiplayer/auth/link", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const authToken = request.header("x-birdgo-auth")?.trim();
  const authUser = authToken ? await authenticateMultiplayerUser(authToken) : undefined;
  if (!authUser) {
    response.status(401).json({ error: "A valid account session is required.", status: 401 });
    return;
  }
  const secret = multiplayerSecret(request);
  if (!secret) {
    response.status(400).json({ error: "The existing guest multiplayer key is required for migration.", status: 400 });
    return;
  }
  try {
    const result = await migrateGuestProfile(secret, authUser.id, authUser.email);
    response.json({ authenticated: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to migrate guest profile.";
    const clientError = message.includes("already linked");
    response.status(clientError ? 409 : 502).json({ error: message, status: clientError ? 409 : 502 });
  }
});

app.put("/api/multiplayer/profile", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const avatarImage = (request.body as { avatarImage?: unknown } | undefined)?.avatarImage;
  if (avatarImage !== undefined && avatarImage !== null && !validAvatarImage(avatarImage)) {
    response.status(400).json({ error: "avatarImage must be a small JPEG, PNG, or WebP data URL.", status: 400 });
    return;
  }
  try {
    const profile = await writeProfileForPlayer(identity.playerId, request.body ?? {});
    response.json({ playerId: identity.playerId, profile, authenticated: Boolean(identity.authUser) });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to save multiplayer profile.", status: 502 });
  }
});

app.get("/api/multiplayer/profile/:playerId", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  try {
    const profile = await readProfile(request.params.playerId);
    if (!profile) {
      response.status(404).json({ error: "Player not found.", status: 404 });
      return;
    }
    const requesterId = identity.playerId;
    const relations = await readBlockRelations(requesterId);
    if (profile.playerId !== requesterId && (relations.blocked.includes(profile.playerId) || relations.blockedBy.includes(profile.playerId))) {
      response.status(404).json({ error: "Player not found.", status: 404 });
      return;
    }
    const { sharePresence: _sharePresence, shareActivity: _shareActivity, ...visibleProfile } = profile;
    const recentCaptures = profile.shareActivity ? await readActivities(profile.playerId) : [];
    response.json({ profile: visibleProfile, recentCapture: recentCaptures[0], recentCaptures });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to load multiplayer profile.", status: 502 });
  }
});

app.put("/api/multiplayer/presence", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const body = request.body as { latitude?: unknown; longitude?: unknown; visible?: unknown };
  const visible = body.visible !== false;
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (visible && (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)) {
    response.status(400).json({ error: "Valid latitude and longitude are required.", status: 400 });
    return;
  }
  try {
    const presence = await writePresenceForPlayer(identity.playerId, latitude, longitude, visible);
    response.json({ presence });
  } catch (error) {
    const message = error instanceof Error && error.message.includes("Profile is required") ? "Create a multiplayer profile before sharing presence." : "Unable to update presence.";
    response.status(message.startsWith("Create") ? 409 : 502).json({ error: message, status: message.startsWith("Create") ? 409 : 502 });
  }
});

app.put("/api/multiplayer/activity", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  try {
    const activity = await writeActivityForPlayer(identity.playerId, request.body ?? {});
    if (activity && identity.authUser) await activateInviteReward(identity.playerId).catch(() => undefined);
    response.json({ activity });
  } catch (error) {
    const clientError = error instanceof Error && (error.message.includes("Profile is required") || error.message.includes("Valid species"));
    response.status(clientError ? 400 : 502).json({ error: error instanceof Error ? error.message : "Unable to share activity.", status: clientError ? 400 : 502 });
  }
});

app.put("/api/multiplayer/block", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const body = request.body as { targetPlayerId?: unknown; blocked?: unknown } | undefined;
  if (typeof body?.targetPlayerId !== "string" || typeof body?.blocked !== "boolean") {
    response.status(400).json({ error: "targetPlayerId and blocked are required.", status: 400 });
    return;
  }
  try {
    await writeBlockForPlayers(identity.playerId, body.targetPlayerId, body.blocked);
    response.json({ ok: true });
  } catch (error) {
    console.error(error);
    response.status(400).json({ error: "Unable to update blocked player.", status: 400 });
  }
});

async function ensureMultiplayerAccountProfile(playerId: string): Promise<void> {
  if (!(await readProfile(playerId))) await writeProfileForPlayer(playerId, {});
}

function requireMultiplayerAccount(identity: MultiplayerIdentity, response: Response): boolean {
  if (identity.authUser) return false;
  response.status(403).json({ error: "Sign in is required for invites and rewards.", status: 403 });
  return true;
}

app.post("/api/multiplayer/invites", async (request, response) => {
  if (multiplayerRateLimited(request)) { response.status(429).json({ error: "Too many multiplayer requests.", status: 429 }); return; }
  let identity: MultiplayerIdentity;
  try { identity = await resolveMultiplayerIdentity(request); } catch (error) { sendMultiplayerIdentityError(response, error); return; }
  if (requireMultiplayerAccount(identity, response) || multiplayerStorageUnavailable(response)) return;
  try {
    await ensureMultiplayerAccountProfile(identity.playerId);
    const social = await readMultiplayerSocial(identity.playerId);
    const invite = social.pendingInvite ?? await createMultiplayerInvite(identity.playerId);
    response.json({ invite });
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : "Unable to create invite.", status: 502 });
  }
});

app.post("/api/multiplayer/invites/redeem", async (request, response) => {
  if (multiplayerRateLimited(request)) { response.status(429).json({ error: "Too many multiplayer requests.", status: 429 }); return; }
  let identity: MultiplayerIdentity;
  try { identity = await resolveMultiplayerIdentity(request); } catch (error) { sendMultiplayerIdentityError(response, error); return; }
  if (requireMultiplayerAccount(identity, response) || multiplayerStorageUnavailable(response)) return;
  await ensureMultiplayerAccountProfile(identity.playerId);
  const code = typeof (request.body as { code?: unknown } | undefined)?.code === "string" ? (request.body as { code: string }).code : "";
  try {
    const invite = await redeemMultiplayerInvite(code, identity.playerId);
    response.json({ invite, friends: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to redeem invite.";
    const clientError = message.includes("invite") || message.includes("account") || message.includes("own");
    response.status(clientError ? 400 : 502).json({ error: message, status: clientError ? 400 : 502 });
  }
});

app.post("/api/multiplayer/invites/activate", async (request, response) => {
  if (multiplayerRateLimited(request)) { response.status(429).json({ error: "Too many multiplayer requests.", status: 429 }); return; }
  let identity: MultiplayerIdentity;
  try { identity = await resolveMultiplayerIdentity(request); } catch (error) { sendMultiplayerIdentityError(response, error); return; }
  if (requireMultiplayerAccount(identity, response) || multiplayerStorageUnavailable(response)) return;
  try {
    await ensureMultiplayerAccountProfile(identity.playerId);
    await activateInviteReward(identity.playerId);
    response.json({ ok: true });
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : "Unable to activate invite reward.", status: 502 });
  }
});

app.get("/api/multiplayer/social", async (request, response) => {
  if (multiplayerRateLimited(request)) { response.status(429).json({ error: "Too many multiplayer requests.", status: 429 }); return; }
  let identity: MultiplayerIdentity;
  try { identity = await resolveMultiplayerIdentity(request); } catch (error) { sendMultiplayerIdentityError(response, error); return; }
  if (requireMultiplayerAccount(identity, response) || multiplayerStorageUnavailable(response)) return;
  try { await ensureMultiplayerAccountProfile(identity.playerId); response.json(await readMultiplayerSocial(identity.playerId)); }
  catch (error) { response.status(502).json({ error: error instanceof Error ? error.message : "Unable to load social state.", status: 502 }); }
});

app.get("/api/multiplayer/blocks", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  try {
    response.json({ blocks: await readBlockedPlayersForPlayer(identity.playerId) });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to load blocked players.", status: 502 });
  }
});

app.get("/api/multiplayer/nearby", async (request, response) => {
  if (multiplayerRateLimited(request)) {
    response.status(429).json({ error: "Too many multiplayer requests.", status: 429 });
    return;
  }
  let identity: MultiplayerIdentity;
  try {
    identity = await resolveMultiplayerIdentity(request);
  } catch (error) {
    sendMultiplayerIdentityError(response, error);
    return;
  }
  if (multiplayerStorageUnavailable(response)) return;
  const latitude = Number(request.query.lat);
  const longitude = Number(request.query.lng);
  const radiusKm = Number(request.query.radiusKm ?? 2);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    response.status(400).json({ error: "Valid lat and lng are required.", status: 400 });
    return;
  }
  try {
    const requesterId = identity.playerId;
    const relations = await readBlockRelations(requesterId);
    const hidden = new Set([...relations.blocked, ...relations.blockedBy]);
    const friendIds = new Set(await readFriendIds(requesterId).catch(() => []));
    const players = (await readNearbyPlayers(latitude, longitude, radiusKm))
      .filter((player) => player.profile.playerId !== requesterId && !hidden.has(player.profile.playerId))
      .map((player) => ({ ...player, isFriend: friendIds.has(player.profile.playerId) }));
    response.json({ players });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Unable to load nearby players.", status: 502 });
  }
});

app.post("/api/identify/compare", async (request, response) => {
  if (identifyRateLimited(request)) {
    response.status(429).json({ error: "Too many identification requests. Try again shortly.", status: 429 });
    return;
  }
  const body = request.body as { imageBase64?: unknown; currentName?: unknown; proposedName?: unknown; hints?: unknown } | undefined;
  const imageBase64 = typeof body?.imageBase64 === "string" ? body.imageBase64 : "";
  const currentName = typeof body?.currentName === "string" ? body.currentName.trim().slice(0, 120) : "";
  const proposedName = typeof body?.proposedName === "string" ? body.proposedName.trim().slice(0, 120) : "";
  if (!imageBase64 || !currentName || !proposedName) {
    response.status(400).json({ error: "imageBase64, currentName, and proposedName are required.", status: 400 });
    return;
  }
  const validHints = Array.isArray(body?.hints)
    ? body.hints.filter((hint): hint is string => typeof hint === "string").map((hint) => hint.trim().slice(0, 120)).filter(Boolean).slice(0, 5)
    : [];
  try {
    const comparison = await compareBirdIdentification(imageBase64, currentName, proposedName, validHints, {
      gemini: process.env.GEMINI_API_KEY,
      openai: openAiIdentificationKey,
    }, process.env.GEMINI_BIRD_MODEL);
    response.json(comparison);
  } catch (error) {
    console.error(error);
    response.status(503).json({ error: "Bird ID comparison is unavailable right now.", status: 503 });
  }
});

const INAT_RATE_WINDOW_MS = 10 * 60 * 1000;
const INAT_RATE_LIMIT = 20;
const inatRequests = new Map<string, { count: number; resetAt: number }>();

function inatRateLimited(request: Request): boolean {
  const key = request.ip ?? "unknown";
  const now = Date.now();
  const entry = inatRequests.get(key);
  if (!entry || entry.resetAt <= now) {
    inatRequests.set(key, { count: 1, resetAt: now + INAT_RATE_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > INAT_RATE_LIMIT;
}

app.post("/api/integrations/inaturalist/token", async (request, response) => {
  if (inatRateLimited(request)) {
    response.status(429).json({ error: "Too many iNaturalist requests. Try again shortly.", status: 429 });
    return;
  }
  const body = request.body as { clientId?: unknown; redirectUri?: unknown; code?: unknown; codeVerifier?: unknown } | undefined;
  const clientId = typeof body?.clientId === "string" ? body.clientId.trim() : "";
  const redirectUri = typeof body?.redirectUri === "string" ? body.redirectUri.trim() : "";
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  const codeVerifier = typeof body?.codeVerifier === "string" ? body.codeVerifier.trim() : "";
  if (!clientId || !redirectUri || !code || !codeVerifier) {
    response.status(400).json({ error: "clientId, redirectUri, code, and codeVerifier are required.", status: 400 });
    return;
  }
  try {
    response.json(await exchangeInaturalistCode({ clientId, redirectUri, code, codeVerifier }));
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : "iNaturalist authorization failed.", status: 502 });
  }
});

app.post("/api/integrations/inaturalist/observations", async (request, response) => {
  if (inatRateLimited(request)) {
    response.status(429).json({ error: "Too many iNaturalist requests. Try again shortly.", status: 429 });
    return;
  }
  const body = request.body as { accessToken?: unknown; speciesGuess?: unknown; sciName?: unknown; observedOn?: unknown; latitude?: unknown; longitude?: unknown; description?: unknown; photoBase64?: unknown } | undefined;
  const accessToken = typeof body?.accessToken === "string" ? body.accessToken.trim() : "";
  const speciesGuess = typeof body?.speciesGuess === "string" ? body.speciesGuess.trim().slice(0, 160) : "";
  const observedOn = typeof body?.observedOn === "string" ? body.observedOn.trim().slice(0, 80) : "";
  const latitude = Number(body?.latitude);
  const longitude = Number(body?.longitude);
  if (!accessToken || !speciesGuess || !observedOn || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    response.status(400).json({ error: "accessToken, speciesGuess, observedOn, latitude, and longitude are required.", status: 400 });
    return;
  }
  try {
    response.json(await createInaturalistObservation(accessToken, {
      speciesGuess,
      sciName: typeof body?.sciName === "string" ? body.sciName.trim().slice(0, 160) : undefined,
      observedOn,
      latitude,
      longitude,
      description: typeof body?.description === "string" ? body.description.trim().slice(0, 1000) : undefined,
      photoBase64: typeof body?.photoBase64 === "string" ? body.photoBase64 : undefined,
    }));
  } catch (error) {
    response.status(502).json({ error: error instanceof Error ? error.message : "Could not create the iNaturalist observation.", status: 502 });
  }
});

app.post("/api/identify", async (request, response) => {
  if (identifyRateLimited(request)) {
    response.status(429).json({ error: "Too many identification requests. Try again shortly.", status: 429 });
    return;
  }
  const { imageBase64, hints } = request.body as { imageBase64?: unknown; hints?: unknown };
  if (typeof imageBase64 !== "string" || !imageBase64) {
    response.status(400).json({ error: "imageBase64 is required", status: 400 });
    return;
  }
  const validHints = Array.isArray(hints)
    ? hints.filter((hint): hint is string => typeof hint === "string").map((hint) => hint.trim().slice(0, 120)).filter(Boolean).slice(0, 5)
    : [];
  try {
    const identification = await identifyBird(imageBase64, validHints, provider, {
      huggingface: process.env.HUGGINGFACE_API_KEY,
      gemini: process.env.GEMINI_API_KEY,
      openai: openAiIdentificationKey,
      huggingfaceModel: process.env.HF_BIRD_MODEL,
      geminiModel: process.env.GEMINI_BIRD_MODEL,
    });
    const [canonical] = await canonicalizeSpecies([{
      commonName: identification.commonName ?? undefined,
      sciName: identification.sciName,
    }], token);
    const referenceImage = await fetchSpeciesReferenceImage(canonical?.canonicalSciName ?? identification.sciName, identification.commonName).catch(() => undefined);
    response.json({
      ...identification,
      canonicalKey: canonical?.canonicalKey,
      canonicalSciName: canonical?.canonicalSciName,
      imageUrl: referenceImage?.url,
      imageAttribution: referenceImage?.attribution,
    });
  } catch (error) {
    console.error(error);
    response.status(502).json({ error: "Bird identification failed", status: 502 });
  }
});

if (!token) console.warn("EBIRD_API_TOKEN is not configured; eBird routes will return 503.");
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  app.listen(port, () => console.info(`BirdGo backend listening on port ${port}`));
}
