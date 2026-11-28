import { fetchNearbyPlayers, saveMultiplayerProfile, shareMultiplayerActivity, updateMultiplayerPresence } from "../api";
import { getLinkedMultiplayerAccessToken } from "./accountAuth";
import { loadMultiplayerSettings, multiplayerSecret, type MultiplayerSettings } from "../store/multiplayer";
import type { CaptureRecord, Coordinates, NearbyPlayer, TrainerProfile } from "../types";

const PRESENCE_PRECISION_METERS = 250;
const ACTIVITY_PRECISION_METERS = 1000;
let lastProfileSyncKey: string | undefined;
let lastProfileSyncAt = 0;

function smallHash(value: string | undefined): number {
  if (!value) return 0;
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  return hash;
}

function coarseCoordinate(value: number, precisionMeters: number): number {
  const degrees = precisionMeters / 111_320;
  return Math.round(value / degrees) * degrees;
}

async function multiplayerCredentials() {
  const [secret, accessToken] = await Promise.all([multiplayerSecret(), getLinkedMultiplayerAccessToken()]);
  return { secret, accessToken };
}

export async function syncMultiplayerProfile(trainer: TrainerProfile, settings?: MultiplayerSettings): Promise<boolean> {
  try {
    const current = settings ?? await loadMultiplayerSettings();
    const syncKey = JSON.stringify([trainer.name, trainer.avatarColor, trainer.accentColor, trainer.accessory, smallHash(trainer.avatarImage), trainer.bio ?? "", current.sharePresence, current.shareActivity]);
    if (syncKey === lastProfileSyncKey && Date.now() - lastProfileSyncAt < 10 * 60 * 1000) return true;
    const secret = await multiplayerSecret();
    await saveMultiplayerProfile(await multiplayerCredentials(), {
      displayName: trainer.name,
      avatarColor: trainer.avatarColor,
      accentColor: trainer.accentColor,
      accessory: trainer.accessory,
      avatarImage: trainer.avatarImage ?? null,
      bio: trainer.bio?.trim() ? trainer.bio.trim() : null,
      sharePresence: current.sharePresence,
      shareActivity: current.shareActivity,
    });
    lastProfileSyncKey = syncKey;
    lastProfileSyncAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

export async function heartbeatMultiplayerPresence(location: Coordinates, trainer: TrainerProfile): Promise<void> {
  try {
    const settings = await loadMultiplayerSettings();
    const secret = await multiplayerSecret();
    if (!(await syncMultiplayerProfile(trainer, settings))) return;
    await updateMultiplayerPresence(await multiplayerCredentials(), {
      latitude: coarseCoordinate(location.latitude, PRESENCE_PRECISION_METERS),
      longitude: coarseCoordinate(location.longitude, PRESENCE_PRECISION_METERS),
      visible: settings.sharePresence,
    });
  } catch {
    // Multiplayer is opportunistic; local birding must never depend on it.
  }
}

export async function shareCaptureWithMultiplayer(record: CaptureRecord): Promise<void> {
  try {
    if (!record.speciesCode || !record.commonName || record.commonName === "Unidentified bird") return;
    const settings = await loadMultiplayerSettings();
    if (!settings.shareActivity) return;
    const secret = await multiplayerSecret();
    await shareMultiplayerActivity(await multiplayerCredentials(), {
      speciesCode: record.speciesCode,
      comName: record.commonName,
      sciName: record.sciName ?? undefined,
      capturedAt: record.timestamp,
      latitude: coarseCoordinate(record.location.latitude, ACTIVITY_PRECISION_METERS),
      longitude: coarseCoordinate(record.location.longitude, ACTIVITY_PRECISION_METERS),
    });
  } catch {
    // Sharing is best-effort and must never block a capture celebration.
  }
}

export async function loadNearbyPlayers(location: Coordinates): Promise<NearbyPlayer[]> {
  try {
    const settings = await loadMultiplayerSettings();
    if (!settings.sharePresence) return [];
    const secret = await multiplayerSecret();
    const response = await fetchNearbyPlayers(await multiplayerCredentials(), coarseCoordinate(location.latitude, PRESENCE_PRECISION_METERS), coarseCoordinate(location.longitude, PRESENCE_PRECISION_METERS));
    return Array.isArray(response.players) ? response.players : [];
  } catch {
    return [];
  }
}
