import { createHash, randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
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
  isFriend?: boolean;
}

export interface MultiplayerAccount {
  authUserId: string;
  playerId: string;
  email?: string;
  updatedAt: string;
}

interface MultiplayerLocalStore {
  profiles: Record<string, MultiplayerProfile>;
  presence: Record<string, MultiplayerPresence>;
  activity: Record<string, MultiplayerCaptureActivity | MultiplayerCaptureActivity[]>;
  blocks: Record<string, string[]>;
  blockedBy: Record<string, string[]>;
  accounts: Record<string, MultiplayerAccount>;
  accountLinks: Record<string, { authUserId: string; playerId: string; createdAt: string }>;
  invites: Record<string, MultiplayerInvite>;
  friendships: Record<string, string[]>;
  rewards: Record<string, string[]>;
}

export interface MultiplayerInvite {
  code: string;
  inviterPlayerId: string;
  status: "pending" | "redeemed" | "rewarded" | "expired";
  redeemedByPlayerId?: string;
  createdAt: string;
  expiresAt: string;
  redeemedAt?: string;
  rewardedAt?: string;
}

export interface MultiplayerSocialState {
  friends: Array<{ playerId: string; displayName?: string; avatarColor?: string; accentColor?: string; accessory?: string; avatarImage?: string; bio?: string; recentCapture?: MultiplayerCaptureActivity }>;
  rewards: string[];
  pendingInvite?: MultiplayerInvite;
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
const PLAYER_ID_PATTERN = /^(?:[a-f0-9]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function validPlayerId(value: string): boolean {
  return PLAYER_ID_PATTERN.test(value);
}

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

function supabaseUrl(): string | undefined {
  return process.env.SUPABASE_URL;
}

function supabaseServiceKey(): string | undefined {
  return process.env.SUPABASE_SERVICE_ROLE_KEY;
}

function useSupabase(): boolean {
  return !localStoreFile() && Boolean(supabaseUrl() && supabaseServiceKey());
}

let supabaseClient: SupabaseClient | undefined;

function supabase(): SupabaseClient {
  if (!supabaseClient) {
    supabaseClient = createClient(supabaseUrl() ?? "", supabaseServiceKey() ?? "", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseClient;
}

function supabaseError(error: { message?: string } | null): void {
  if (error) throw new Error(error.message ?? "Supabase request failed.");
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
  if (!file) return { profiles: {}, presence: {}, activity: {}, blocks: {}, blockedBy: {}, accounts: {}, accountLinks: {}, invites: {}, friendships: {}, rewards: {} };
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<MultiplayerLocalStore>;
    return { profiles: parsed.profiles ?? {}, presence: parsed.presence ?? {}, activity: parsed.activity ?? {}, blocks: parsed.blocks ?? {}, blockedBy: parsed.blockedBy ?? {}, accounts: parsed.accounts ?? {}, accountLinks: parsed.accountLinks ?? {}, invites: parsed.invites ?? {}, friendships: parsed.friendships ?? {}, rewards: parsed.rewards ?? {} };
  } catch {
    return { profiles: {}, presence: {}, activity: {}, blocks: {}, blockedBy: {}, accounts: {}, accountLinks: {}, invites: {}, friendships: {}, rewards: {} };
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
  return Boolean(localStoreFile() || useSupabase() || (kvUrl() && kvToken()));
}

export function playerIdFromSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex").slice(0, 32);
}

export function playerIdFromAuthUser(authUserId: string): string {
  return createHash("sha256").update(`birdgo-auth:${authUserId.toLowerCase()}`).digest("hex").slice(0, 32);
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

function accountKey(authUserId: string): string {
  return `birdgo:multiplayer:account:${authUserId.toLowerCase()}`;
}

function accountLinkKey(legacyPlayerId: string): string {
  return `birdgo:multiplayer:account-link:${legacyPlayerId}`;
}

const geoKey = "birdgo:multiplayer:geo";

function profileToRow(profile: MultiplayerProfile): Record<string, unknown> {
  return {
    player_id: profile.playerId,
    display_name: profile.displayName,
    avatar_color: profile.avatarColor,
    accent_color: profile.accentColor,
    accessory: profile.accessory,
    avatar_image: profile.avatarImage ?? null,
    bio: profile.bio ?? null,
    share_presence: profile.sharePresence,
    share_activity: profile.shareActivity,
    updated_at: profile.updatedAt,
  };
}

function profileFromRow(row: Record<string, unknown>): MultiplayerProfile {
  return {
    playerId: String(row.player_id),
    displayName: String(row.display_name ?? "Birder"),
    avatarColor: String(row.avatar_color ?? "#2f8ee8") as MultiplayerProfile["avatarColor"],
    accentColor: String(row.accent_color ?? "#ffffff"),
    accessory: String(row.accessory ?? "cap") as MultiplayerProfile["accessory"],
    avatarImage: typeof row.avatar_image === "string" ? row.avatar_image : undefined,
    bio: typeof row.bio === "string" ? row.bio : undefined,
    sharePresence: row.share_presence !== false,
    shareActivity: row.share_activity !== false,
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function presenceFromRow(row: Record<string, unknown>): MultiplayerPresence {
  return {
    playerId: String(row.player_id),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    precisionMeters: Number(row.precision_meters ?? PRESENCE_PRECISION_METERS),
    lastSeenAt: String(row.last_seen_at),
  };
}

function activityToRow(playerId: string, activity: MultiplayerCaptureActivity): Record<string, unknown> {
  return {
    player_id: playerId,
    species_code: activity.speciesCode,
    com_name: activity.comName,
    sci_name: activity.sciName ?? null,
    captured_at: activity.capturedAt,
    latitude: activity.latitude,
    longitude: activity.longitude,
    precision_meters: activity.precisionMeters,
  };
}

function activityFromRow(row: Record<string, unknown>): MultiplayerCaptureActivity {
  return {
    speciesCode: String(row.species_code),
    comName: String(row.com_name),
    sciName: typeof row.sci_name === "string" ? row.sci_name : undefined,
    capturedAt: String(row.captured_at),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    precisionMeters: Number(row.precision_meters ?? ACTIVITY_PRECISION_METERS),
  };
}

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
  if (!validPlayerId(playerId)) return undefined;
  if (localStoreFile()) return (await readLocalStore()).profiles[playerId];
  if (useSupabase()) {
    const { data, error } = await supabase().from("birdgo_profiles").select("*").eq("player_id", playerId).maybeSingle();
    supabaseError(error);
    return data ? profileFromRow(data) : undefined;
  }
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
  if (useSupabase()) {
    const { error } = await supabase().from("birdgo_presence").delete().eq("player_id", playerId);
    supabaseError(error);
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
  if (useSupabase()) {
    const { error } = await supabase().from("birdgo_activity").delete().eq("player_id", playerId);
    supabaseError(error);
    return;
  }
  await upstashCommand(["DEL", activityKey(playerId)]);
}


function inviteFromRow(row: Record<string, unknown>): MultiplayerInvite {
  return {
    code: String(row.code),
    inviterPlayerId: String(row.inviter_player_id),
    status: String(row.status) as MultiplayerInvite["status"],
    redeemedByPlayerId: typeof row.redeemed_by_player_id === "string" ? row.redeemed_by_player_id : undefined,
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
    redeemedAt: typeof row.redeemed_at === "string" ? row.redeemed_at : undefined,
    rewardedAt: typeof row.rewarded_at === "string" ? row.rewarded_at : undefined,
  };
}

function requireInviteStorage(): void {
  if (!localStoreFile() && !useSupabase()) throw new Error("Invites require durable multiplayer storage.");
}

export async function createMultiplayerInvite(inviterPlayerId: string): Promise<MultiplayerInvite> {
  requireInviteStorage();
  const now = new Date();
  const invite: MultiplayerInvite = {
    code: randomBytes(9).toString("base64url"),
    inviterPlayerId,
    status: "pending",
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.invites[invite.code] = invite;
      await writeLocalStore(store);
    });
    return invite;
  }
  const { error } = await supabase().from("birdgo_invites").insert({
    code: invite.code,
    inviter_player_id: inviterPlayerId,
    status: invite.status,
    created_at: invite.createdAt,
    expires_at: invite.expiresAt,
  });
  supabaseError(error);
  return invite;
}

async function insertFriendPair(a: string, b: string): Promise<void> {
  if (a === b) return;
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.friendships[a] = [...new Set([...(store.friendships[a] ?? []), b])];
      store.friendships[b] = [...new Set([...(store.friendships[b] ?? []), a])];
      await writeLocalStore(store);
    });
    return;
  }
  const { error } = await supabase().from("birdgo_friendships").upsert([
    { player_id: a, friend_player_id: b },
    { player_id: b, friend_player_id: a },
  ], { onConflict: "player_id,friend_player_id", ignoreDuplicates: true });
  supabaseError(error);
}

async function grantReward(playerId: string, rewardKey: string): Promise<void> {
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.rewards[playerId] = [...new Set([...(store.rewards[playerId] ?? []), rewardKey])];
      await writeLocalStore(store);
    });
    return;
  }
  const { error } = await supabase().from("birdgo_rewards").upsert({ player_id: playerId, reward_key: rewardKey }, { onConflict: "player_id,reward_key", ignoreDuplicates: true });
  supabaseError(error);
}

export async function redeemMultiplayerInvite(codeInput: string, inviteePlayerId: string): Promise<MultiplayerInvite> {
  requireInviteStorage();
  const code = cleanText(codeInput, 32);
  if (!code) throw new Error("A valid invite code is required.");
  if (localStoreFile()) {
    return enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      const invite = store.invites[code];
      if (!invite || invite.status !== "pending" || Date.parse(invite.expiresAt) < Date.now()) throw new Error("Invalid or unavailable invite.");
      if (invite.inviterPlayerId === inviteePlayerId) throw new Error("You cannot redeem your own invite.");
      if (Object.values(store.invites).some((entry) => entry.redeemedByPlayerId === inviteePlayerId)) throw new Error("This account has already redeemed an invite.");
      if ((store.blocks[inviteePlayerId] ?? []).includes(invite.inviterPlayerId) || (store.blocks[invite.inviterPlayerId] ?? []).includes(inviteePlayerId)) throw new Error("Invalid or unavailable invite.");
      const redeemed = { ...invite, status: "redeemed" as const, redeemedByPlayerId: inviteePlayerId, redeemedAt: new Date().toISOString() };
      store.invites[code] = redeemed;
      store.friendships[invite.inviterPlayerId] = [...new Set([...(store.friendships[invite.inviterPlayerId] ?? []), inviteePlayerId])];
      store.friendships[inviteePlayerId] = [...new Set([...(store.friendships[inviteePlayerId] ?? []), invite.inviterPlayerId])];
      await writeLocalStore(store);
      return redeemed;
    });
  }
  const { data: existingInvitee, error: existingError } = await supabase().from("birdgo_invites").select("code").eq("redeemed_by_player_id", inviteePlayerId).limit(1);
  supabaseError(existingError);
  if (existingInvitee?.length) throw new Error("This account has already redeemed an invite.");
  const { data: candidate, error: candidateError } = await supabase().from("birdgo_invites").select("*").eq("code", code).eq("status", "pending").gt("expires_at", new Date().toISOString()).maybeSingle();
  supabaseError(candidateError);
  if (!candidate || String(candidate.inviter_player_id) === inviteePlayerId) throw new Error("Invalid or unavailable invite.");
  const inviterPlayerId = String(candidate.inviter_player_id);
  const relations = await readBlockRelations(inviteePlayerId);
  if (relations.blocked.includes(inviterPlayerId) || relations.blockedBy.includes(inviterPlayerId)) throw new Error("Invalid or unavailable invite.");
  const { data, error } = await supabase().from("birdgo_invites")
    .update({ status: "redeemed", redeemed_by_player_id: inviteePlayerId, redeemed_at: new Date().toISOString() })
    .eq("code", code).eq("status", "pending").gt("expires_at", new Date().toISOString()).neq("inviter_player_id", inviteePlayerId).select("*").maybeSingle();
  supabaseError(error);
  if (!data) throw new Error("Invalid or unavailable invite.");
  const invite = inviteFromRow(data as Record<string, unknown>);
  await insertFriendPair(invite.inviterPlayerId, inviteePlayerId);
  return invite;
}

export async function activateInviteReward(playerId: string): Promise<void> {
  if (!localStoreFile() && !useSupabase()) return;
  let inviter: string | undefined;
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      const invite = Object.values(store.invites).find((entry) => entry.redeemedByPlayerId === playerId && entry.status === "redeemed");
      if (!invite) return;
      invite.status = "rewarded";
      invite.rewardedAt = new Date().toISOString();
      store.rewards[playerId] = [...new Set([...(store.rewards[playerId] ?? []), "flocking-together"])]
      store.rewards[invite.inviterPlayerId] = [...new Set([...(store.rewards[invite.inviterPlayerId] ?? []), "flocking-together"])]
      await writeLocalStore(store);
    });
    return;
  }
  const { data, error } = await supabase().from("birdgo_invites").update({ status: "rewarded", rewarded_at: new Date().toISOString() })
    .eq("redeemed_by_player_id", playerId).eq("status", "redeemed").select("inviter_player_id").maybeSingle();
  supabaseError(error);
  inviter = typeof data?.inviter_player_id === "string" ? data.inviter_player_id : undefined;
  if (inviter) {
    await grantReward(playerId, "flocking-together");
    await grantReward(inviter, "flocking-together");
  }
}

export async function readFriendIds(playerId: string): Promise<string[]> {
  if (localStoreFile()) return uniqueIds((await readLocalStore()).friendships[playerId]);
  if (useSupabase()) {
    const { data, error } = await supabase().from("birdgo_friendships").select("friend_player_id").eq("player_id", playerId).limit(100);
    supabaseError(error);
    return uniqueIds((data ?? []).map((row) => row.friend_player_id));
  }
  return [];
}

export async function readMultiplayerSocial(playerId: string): Promise<MultiplayerSocialState> {
  requireInviteStorage();
  let friendIds: string[] = [];
  let rewards: string[] = [];
  let pendingInvite: MultiplayerInvite | undefined;
  if (localStoreFile()) {
    const store = await readLocalStore();
    friendIds = store.friendships[playerId] ?? [];
    rewards = store.rewards[playerId] ?? [];
    pendingInvite = Object.values(store.invites).find((entry) => entry.inviterPlayerId === playerId && entry.status === "pending" && Date.parse(entry.expiresAt) > Date.now());
  } else {
    const [friendsResult, rewardsResult, invitesResult] = await Promise.all([
      supabase().from("birdgo_friendships").select("friend_player_id").eq("player_id", playerId),
      supabase().from("birdgo_rewards").select("reward_key").eq("player_id", playerId),
      supabase().from("birdgo_invites").select("*").eq("inviter_player_id", playerId).eq("status", "pending").gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(1),
    ]);
    supabaseError(friendsResult.error); supabaseError(rewardsResult.error); supabaseError(invitesResult.error);
    friendIds = (friendsResult.data ?? []).map((row) => String(row.friend_player_id));
    rewards = (rewardsResult.data ?? []).map((row) => String(row.reward_key));
    pendingInvite = invitesResult.data?.[0] ? inviteFromRow(invitesResult.data[0] as Record<string, unknown>) : undefined;
  }
  const relations = await readBlockRelations(playerId).catch(() => ({ blocked: [], blockedBy: [] }));
  const hidden = new Set([...relations.blocked, ...relations.blockedBy]);
  friendIds = friendIds.filter((friendId) => !hidden.has(friendId));
  const friends = [];
  for (const friendId of friendIds.slice(0, 50)) {
    const profile = await readProfile(friendId).catch(() => undefined);
    const recentCapture = profile?.shareActivity ? await readActivity(friendId).catch(() => undefined) : undefined;
    friends.push({ playerId: friendId, displayName: profile?.displayName, avatarColor: profile?.avatarColor, accentColor: profile?.accentColor, accessory: profile?.accessory, avatarImage: profile?.avatarImage, bio: profile?.bio, ...(recentCapture ? { recentCapture } : {}) });
  }
  return { friends, rewards, pendingInvite };
}

export async function writeAccountLink(legacyPlayerId: string, authUserId: string, playerId: string): Promise<void> {
  const link = { authUserId: authUserId.toLowerCase(), playerId, createdAt: new Date().toISOString() };
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.accountLinks[legacyPlayerId] = link;
      await writeLocalStore(store);
    });
    return;
  }
  if (useSupabase()) {
    const { error } = await supabase().from("birdgo_account_links").upsert({
      legacy_player_id: legacyPlayerId,
      auth_user_id: link.authUserId,
      player_id: playerId,
      created_at: link.createdAt,
    }, { onConflict: "legacy_player_id" });
    supabaseError(error);
    return;
  }
  await upstashCommand(["SET", accountLinkKey(legacyPlayerId), JSON.stringify(link)]);
}

export async function readAccountLink(legacyPlayerId: string): Promise<{ authUserId: string; playerId: string; createdAt: string } | undefined> {
  if (localStoreFile()) return (await readLocalStore()).accountLinks[legacyPlayerId];
  if (useSupabase()) {
    const { data, error } = await supabase().from("birdgo_account_links").select("*").eq("legacy_player_id", legacyPlayerId).maybeSingle();
    supabaseError(error);
    return data ? { authUserId: String(data.auth_user_id), playerId: String(data.player_id), createdAt: String(data.created_at) } : undefined;
  }
  return parseJson<{ authUserId: string; playerId: string; createdAt: string }>(await upstashCommand<string | null>(["GET", accountLinkKey(legacyPlayerId)]));
}

export async function writeAccount(authUserId: string, email?: string): Promise<MultiplayerAccount> {
  const normalizedAuthUserId = authUserId.toLowerCase();
  const account: MultiplayerAccount = {
    authUserId: normalizedAuthUserId,
    playerId: playerIdFromAuthUser(normalizedAuthUserId),
    email,
    updatedAt: new Date().toISOString(),
  };
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.accounts[normalizedAuthUserId] = account;
      await writeLocalStore(store);
    });
    return account;
  }
  if (useSupabase()) {
    const { error } = await supabase().from("birdgo_accounts").upsert({
      auth_user_id: normalizedAuthUserId,
      player_id: account.playerId,
      email: email ?? null,
      updated_at: account.updatedAt,
    }, { onConflict: "auth_user_id" });
    supabaseError(error);
    return account;
  }
  await upstashCommand(["SET", accountKey(normalizedAuthUserId), JSON.stringify(account)]);
  return account;
}

export async function readAccount(authUserId: string): Promise<MultiplayerAccount | undefined> {
  const normalizedAuthUserId = authUserId.toLowerCase();
  if (localStoreFile()) return (await readLocalStore()).accounts[normalizedAuthUserId];
  if (useSupabase()) {
    const { data, error } = await supabase().from("birdgo_accounts").select("*").eq("auth_user_id", normalizedAuthUserId).maybeSingle();
    supabaseError(error);
    return data ? {
      authUserId: String(data.auth_user_id),
      playerId: String(data.player_id),
      email: typeof data.email === "string" ? data.email : undefined,
      updatedAt: String(data.updated_at),
    } : undefined;
  }
  return parseJson<MultiplayerAccount>(await upstashCommand<string | null>(["GET", accountKey(normalizedAuthUserId)]));
}

export async function writeProfileForPlayer(playerId: string, input: MultiplayerProfileInput): Promise<MultiplayerProfile> {
  const existing = await readProfile(playerId);
  const profile = sanitizeProfileInput(playerId, input, existing);
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      store.profiles[playerId] = profile;
      await writeLocalStore(store);
    });
  } else if (useSupabase()) {
    const { error } = await supabase().from("birdgo_profiles").upsert(profileToRow(profile), { onConflict: "player_id" });
    supabaseError(error);
  } else {
    await upstashCommand(["SET", profileKey(playerId), JSON.stringify(profile)]);
  }
  if (!profile.sharePresence) await deletePresence(playerId);
  if (!profile.shareActivity) await deleteActivity(playerId);
  return profile;
}

export async function writeProfile(secret: string, input: MultiplayerProfileInput): Promise<MultiplayerProfile> {
  return writeProfileForPlayer(playerIdFromSecret(secret), input);
}

export async function writePresenceForPlayer(playerId: string, latitude: number, longitude: number, visible: boolean): Promise<MultiplayerPresence | undefined> {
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
  if (useSupabase()) {
    const { error } = await supabase().from("birdgo_presence").upsert({
      player_id: playerId,
      latitude: presence.latitude,
      longitude: presence.longitude,
      precision_meters: presence.precisionMeters,
      last_seen_at: presence.lastSeenAt,
    }, { onConflict: "player_id" });
    supabaseError(error);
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

export async function writeActivityForPlayer(playerId: string, input: { speciesCode?: unknown; comName?: unknown; sciName?: unknown; capturedAt?: unknown; latitude?: unknown; longitude?: unknown }): Promise<MultiplayerCaptureActivity | undefined> {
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
  if (useSupabase()) {
    const { error } = await supabase().from("birdgo_activity").insert(activityToRow(playerId, activity));
    supabaseError(error);
    const { data: rows, error: readError } = await supabase().from("birdgo_activity").select("id").eq("player_id", playerId).order("captured_at", { ascending: false }).limit(20);
    supabaseError(readError);
    const staleIds = (rows ?? []).slice(5).map((row) => row.id).filter(Boolean);
    if (staleIds.length) {
      const { error: pruneError } = await supabase().from("birdgo_activity").delete().in("id", staleIds);
      supabaseError(pruneError);
    }
    return activity;
  }
  const existing = normalizeActivities(parseJson<MultiplayerCaptureActivity | MultiplayerCaptureActivity[]>(await upstashCommand<string | null>(["GET", activityKey(playerId)])));
  await upstashCommand(["SET", activityKey(playerId), JSON.stringify([activity, ...existing].slice(0, 5))]);
  return activity;
}

export async function writePresence(secret: string, latitude: number, longitude: number, visible: boolean): Promise<MultiplayerPresence | undefined> {
  return writePresenceForPlayer(playerIdFromSecret(secret), latitude, longitude, visible);
}

export async function writeActivity(secret: string, input: { speciesCode?: unknown; comName?: unknown; sciName?: unknown; capturedAt?: unknown; latitude?: unknown; longitude?: unknown }): Promise<MultiplayerCaptureActivity | undefined> {
  return writeActivityForPlayer(playerIdFromSecret(secret), input);
}


export async function deleteMultiplayerAccountData(authUserId: string, playerId: string): Promise<void> {
  const normalizedAuthUserId = authUserId.toLowerCase();
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      const linkedLegacyIds = Object.entries(store.accountLinks)
        .filter(([, link]) => link.authUserId === normalizedAuthUserId || link.playerId === playerId)
        .map(([legacyPlayerId]) => legacyPlayerId);
      const deletedIds = new Set([playerId, ...linkedLegacyIds]);
      for (const id of deletedIds) {
        delete store.profiles[id];
        delete store.presence[id];
        delete store.activity[id];
        delete store.blocks[id];
        delete store.blockedBy[id];
        delete store.friendships[id];
        delete store.rewards[id];
      }
      for (const [id, targets] of Object.entries(store.blocks)) store.blocks[id] = targets.filter((target) => !deletedIds.has(target));
      for (const [id, targets] of Object.entries(store.blockedBy)) store.blockedBy[id] = targets.filter((target) => !deletedIds.has(target));
      for (const [id, friends] of Object.entries(store.friendships)) store.friendships[id] = friends.filter((friend) => !deletedIds.has(friend));
      for (const [code, invite] of Object.entries(store.invites)) {
        if (deletedIds.has(invite.inviterPlayerId) || (invite.redeemedByPlayerId && deletedIds.has(invite.redeemedByPlayerId))) delete store.invites[code];
      }
      for (const legacyPlayerId of linkedLegacyIds) delete store.accountLinks[legacyPlayerId];
      delete store.accounts[normalizedAuthUserId];
      await writeLocalStore(store);
    });
    return;
  }
  if (!useSupabase()) throw new Error("Account deletion requires durable multiplayer storage.");
  const { data: links, error: linksError } = await supabase().from("birdgo_account_links").select("legacy_player_id").eq("auth_user_id", normalizedAuthUserId);
  supabaseError(linksError);
  const ids = [playerId, ...(links ?? []).map((row) => String(row.legacy_player_id))];
  for (const table of ["birdgo_invites", "birdgo_friendships", "birdgo_rewards", "birdgo_blocks", "birdgo_activity", "birdgo_presence"] as const) {
    const column = table === "birdgo_invites" ? "inviter_player_id" : table === "birdgo_friendships" ? "player_id" : table === "birdgo_rewards" ? "player_id" : table === "birdgo_blocks" ? "blocker_id" : "player_id";
    const { error } = await supabase().from(table).delete().in(column, ids);
    supabaseError(error);
  }
  const { error: redeemedError } = await supabase().from("birdgo_invites").delete().in("redeemed_by_player_id", ids);
  supabaseError(redeemedError);
  const { error: reverseFriendError } = await supabase().from("birdgo_friendships").delete().in("friend_player_id", ids);
  supabaseError(reverseFriendError);
  const { error: reverseBlockError } = await supabase().from("birdgo_blocks").delete().in("blocked_id", ids);
  supabaseError(reverseBlockError);
  const { error: accountLinksError } = await supabase().from("birdgo_account_links").delete().eq("auth_user_id", normalizedAuthUserId);
  supabaseError(accountLinksError);
  const { error: accountError } = await supabase().from("birdgo_accounts").delete().eq("auth_user_id", normalizedAuthUserId);
  supabaseError(accountError);
  const { error: profileError } = await supabase().from("birdgo_profiles").delete().in("player_id", ids);
  supabaseError(profileError);
}

export async function migrateGuestProfile(secret: string, authUserId: string, email?: string): Promise<{ account: MultiplayerAccount; profile: MultiplayerProfile; migratedGuest: boolean }> {
  const account = await writeAccount(authUserId, email);
  const targetPlayerId = account.playerId;
  const legacyPlayerId = playerIdFromSecret(secret);
  const existingLink = await readAccountLink(legacyPlayerId);
  if (existingLink && existingLink.authUserId !== account.authUserId) throw new Error("This guest profile is already linked to a different account.");
  const legacyProfile = legacyPlayerId === targetPlayerId ? undefined : await readProfile(legacyPlayerId);
  let targetProfile = await readProfile(targetPlayerId);
  if (!targetProfile) {
    targetProfile = await writeProfileForPlayer(targetPlayerId, legacyProfile ? {
      displayName: legacyProfile.displayName,
      avatarColor: legacyProfile.avatarColor,
      accentColor: legacyProfile.accentColor,
      accessory: legacyProfile.accessory,
      avatarImage: legacyProfile.avatarImage ?? null,
      bio: legacyProfile.bio ?? null,
      sharePresence: legacyProfile.sharePresence,
      shareActivity: legacyProfile.shareActivity,
    } : {});
  }
  if (legacyProfile) {
    if (!(await readActivities(targetPlayerId)).length) {
      const legacyActivities = await readActivities(legacyPlayerId);
      for (const activity of [...legacyActivities].reverse()) {
        await writeActivityForPlayer(targetPlayerId, activity).catch(() => undefined);
      }
    }
    const relations = await readBlockRelations(legacyPlayerId);
    for (const blockedId of relations.blocked) {
      if (blockedId !== targetPlayerId) await writeBlockForPlayers(targetPlayerId, blockedId, true).catch(() => undefined);
    }
    for (const blockerId of relations.blockedBy) {
      if (blockerId !== targetPlayerId) await writeBlockForPlayers(blockerId, targetPlayerId, true).catch(() => undefined);
    }
    await writeProfileForPlayer(legacyPlayerId, { sharePresence: false, shareActivity: false });
    targetProfile = await readProfile(targetPlayerId) ?? targetProfile;
  }
  if (legacyPlayerId !== targetPlayerId) await writeAccountLink(legacyPlayerId, account.authUserId, targetPlayerId);
  return { account, profile: targetProfile, migratedGuest: Boolean(legacyProfile) };
}

export async function readActivities(playerId: string): Promise<MultiplayerCaptureActivity[]> {
  if (localStoreFile()) return normalizeActivities((await readLocalStore()).activity[playerId]);
  if (useSupabase()) {
    const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase().from("birdgo_activity").select("*").eq("player_id", playerId).gte("captured_at", cutoff).order("captured_at", { ascending: false }).limit(5);
    supabaseError(error);
    return normalizeActivities((data ?? []).map((row) => activityFromRow(row)));
  }
  return normalizeActivities(parseJson<MultiplayerCaptureActivity | MultiplayerCaptureActivity[]>(await upstashCommand<string | null>(["GET", activityKey(playerId)])));
}

export async function readActivity(playerId: string): Promise<MultiplayerCaptureActivity | undefined> {
  return (await readActivities(playerId))[0];
}

function uniqueIds(value: unknown): string[] {
  return Array.isArray(value) ? Array.from(new Set(value.filter((entry): entry is string => typeof entry === "string" && validPlayerId(entry)))).slice(0, 100) : [];
}

export async function readBlockRelations(playerId: string): Promise<{ blocked: string[]; blockedBy: string[] }> {
  if (!validPlayerId(playerId)) return { blocked: [], blockedBy: [] };
  if (localStoreFile()) {
    const store = await readLocalStore();
    return { blocked: uniqueIds(store.blocks[playerId]), blockedBy: uniqueIds(store.blockedBy[playerId]) };
  }
  if (useSupabase()) {
    const [outgoing, incoming] = await Promise.all([
      supabase().from("birdgo_blocks").select("blocked_id").eq("blocker_id", playerId).limit(100),
      supabase().from("birdgo_blocks").select("blocker_id").eq("blocked_id", playerId).limit(100),
    ]);
    supabaseError(outgoing.error);
    supabaseError(incoming.error);
    return {
      blocked: uniqueIds((outgoing.data ?? []).map((row) => row.blocked_id)),
      blockedBy: uniqueIds((incoming.data ?? []).map((row) => row.blocker_id)),
    };
  }
  const [blocked, blockedBy] = await Promise.all([
    upstashCommand<string | null>(["GET", blocksKey(playerId)]),
    upstashCommand<string | null>(["GET", blockedByKey(playerId)]),
  ]);
  return { blocked: uniqueIds(parseJson<unknown>(blocked)), blockedBy: uniqueIds(parseJson<unknown>(blockedBy)) };
}

export async function writeBlockForPlayers(blockerPlayerId: string, targetPlayerId: string, blocked: boolean): Promise<void> {
  const playerId = blockerPlayerId;
  if (!validPlayerId(playerId) || !validPlayerId(targetPlayerId) || targetPlayerId === playerId) throw new Error("A valid target player is required.");
  if (localStoreFile()) {
    await enqueueLocalWrite(async () => {
      const store = await readLocalStore();
      const outgoing = new Set(uniqueIds(store.blocks[playerId]));
      const incoming = new Set(uniqueIds(store.blockedBy[targetPlayerId]));
      if (blocked) {
        outgoing.add(targetPlayerId);
        incoming.add(playerId);
        store.friendships[playerId] = (store.friendships[playerId] ?? []).filter((friendId) => friendId !== targetPlayerId);
        store.friendships[targetPlayerId] = (store.friendships[targetPlayerId] ?? []).filter((friendId) => friendId !== playerId);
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
  if (useSupabase()) {
    if (blocked) {
      const { error } = await supabase().from("birdgo_blocks").upsert({ blocker_id: playerId, blocked_id: targetPlayerId }, { onConflict: "blocker_id,blocked_id" });
      supabaseError(error);
      const { error: friendError } = await supabase().from("birdgo_friendships").delete().or(`and(player_id.eq.${playerId},friend_player_id.eq.${targetPlayerId}),and(player_id.eq.${targetPlayerId},friend_player_id.eq.${playerId})`);
      supabaseError(friendError);
    } else {
      const { error } = await supabase().from("birdgo_blocks").delete().eq("blocker_id", playerId).eq("blocked_id", targetPlayerId);
      supabaseError(error);
    }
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

export async function writeBlock(secret: string, targetPlayerId: string, blocked: boolean): Promise<void> {
  return writeBlockForPlayers(playerIdFromSecret(secret), targetPlayerId, blocked);
}

export async function readBlockedPlayersForPlayer(playerId: string): Promise<Array<{ playerId: string; displayName?: string; avatarColor?: string; accentColor?: string; accessory?: MultiplayerProfile["accessory"]; avatarImage?: string; bio?: string }>> {
  const { blocked } = await readBlockRelations(playerId);
  const players = [];
  for (const targetPlayerId of blocked.slice(0, 30)) {
    const profile = await readProfile(targetPlayerId);
    players.push(profile ? { playerId: targetPlayerId, displayName: profile.displayName, avatarColor: profile.avatarColor, accentColor: profile.accentColor, accessory: profile.accessory, avatarImage: profile.avatarImage, bio: profile.bio } : { playerId: targetPlayerId });
  }
  return players;
}

export async function readBlockedPlayers(secret: string): Promise<Array<{ playerId: string; displayName?: string; avatarColor?: string; accentColor?: string; accessory?: MultiplayerProfile["accessory"]; avatarImage?: string; bio?: string }>> {
  return readBlockedPlayersForPlayer(playerIdFromSecret(secret));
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
  if (useSupabase()) {
    const { data: presenceRows, error: presenceError } = await supabase().rpc("birdgo_nearby_presence", {
      in_lat: latitude,
      in_lng: longitude,
      in_radius_km: boundedRadius,
      in_limit: boundedLimit,
    });
    supabaseError(presenceError);
    const candidates = ((presenceRows ?? []) as Record<string, unknown>[]).map((row) => presenceFromRow(row)).filter((presence) => activePresence(presence, now));
    const playerIds = candidates.map((presence) => presence.playerId);
    if (!playerIds.length) return [];
    const { data: profileRows, error: profilesError } = await supabase().from("birdgo_profiles").select("*").in("player_id", playerIds);
    supabaseError(profilesError);
    const profiles = new Map((profileRows ?? []).map((row) => [String(row.player_id), profileFromRow(row)]));
    const cutoff = new Date(now - 48 * 60 * 60 * 1000).toISOString();
    const { data: activityRows, error: activityError } = await supabase().from("birdgo_activity").select("*").in("player_id", playerIds).gte("captured_at", cutoff).order("captured_at", { ascending: false }).limit(playerIds.length * 5);
    supabaseError(activityError);
    const activities = new Map<string, MultiplayerCaptureActivity[]>();
    for (const row of activityRows ?? []) {
      const playerId = String(row.player_id);
      const entries = activities.get(playerId) ?? [];
      if (entries.length < 5) entries.push(activityFromRow(row));
      activities.set(playerId, entries);
    }
    const players: NearbyPlayer[] = [];
    for (const presence of candidates) {
      const profile = profiles.get(presence.playerId);
      if (!profile?.sharePresence) continue;
      const recentCaptures = profile.shareActivity ? activities.get(presence.playerId) ?? [] : [];
      players.push({ profile: publicProfile(profile), presence, recentCapture: recentCaptures[0], recentCaptures });
    }
    return players;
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
