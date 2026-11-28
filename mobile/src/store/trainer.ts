import AsyncStorage from "@react-native-async-storage/async-storage";
import type { TrainerAccessory, TrainerProfile } from "../types";
import { notifyCollectionChanged } from "../utils/collectionEvents";

const TRAINER_KEY = "birdgo.trainer-profile-v1";
const validColors = new Set(["#2f8ee8", "#2f7d5b", "#7d64f2", "#d97941", "#c94f7c", "#263d78"]);
const validAccentColors = new Set(["#ffffff", "#ffd766", "#72e7ff", "#65d184", "#f0a6c1", "#d7ccff"]);
const validAccessories = new Set<TrainerAccessory>(["none", "cap", "visor", "hood"]);

const NAME_ADJECTIVES = ["Curious", "Patient", "Swift", "Quiet", "Bright", "Wandering", "Early", "Keen"];
const NAME_BIRDS = ["Cardinal", "Warbler", "Sparrow", "Owl", "Finch", "Heron", "Hawk", "Wren"];

function generatedTrainerName(): string {
  const adjective = NAME_ADJECTIVES[Math.floor(Math.random() * NAME_ADJECTIVES.length)];
  const bird = NAME_BIRDS[Math.floor(Math.random() * NAME_BIRDS.length)];
  return `${adjective} ${bird} ${100 + Math.floor(Math.random() * 900)}`;
}

export const defaultTrainerProfile: TrainerProfile = {
  name: "Trainer",
  avatarColor: "#2f8ee8",
  accentColor: "#ffffff",
  accessory: "cap",
};

function validAvatarImage(value: unknown): value is string {
  return typeof value === "string" && value.length <= 120_000 && /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}

export function sanitizeTrainerProfile(value?: Partial<TrainerProfile>): TrainerProfile {
  return {
    name: typeof value?.name === "string" && value.name.trim() ? value.name.trim().slice(0, 24) : defaultTrainerProfile.name,
    avatarColor: validColors.has(value?.avatarColor ?? "") ? value?.avatarColor as string : defaultTrainerProfile.avatarColor,
    accentColor: validAccentColors.has(value?.accentColor ?? "") ? value?.accentColor as string : defaultTrainerProfile.accentColor,
    accessory: validAccessories.has(value?.accessory as TrainerAccessory) ? value?.accessory as TrainerAccessory : defaultTrainerProfile.accessory,
    ...(validAvatarImage(value?.avatarImage) ? { avatarImage: value.avatarImage } : {}),
    ...(typeof value?.bio === "string" && value.bio.trim() ? { bio: value.bio.trim().slice(0, 120) } : {}),
  };
}

export async function loadTrainerProfile(): Promise<TrainerProfile> {
  const raw = await AsyncStorage.getItem(TRAINER_KEY);
  if (!raw) {
    const profile = { ...defaultTrainerProfile, name: generatedTrainerName() };
    await AsyncStorage.setItem(TRAINER_KEY, JSON.stringify(profile)).catch(() => undefined);
    return profile;
  }
  try {
    return sanitizeTrainerProfile(JSON.parse(raw) as Partial<TrainerProfile>);
  } catch {
    return defaultTrainerProfile;
  }
}

export async function saveTrainerProfile(profile: TrainerProfile): Promise<TrainerProfile> {
  const clean = sanitizeTrainerProfile(profile);
  await AsyncStorage.setItem(TRAINER_KEY, JSON.stringify(clean));
  notifyCollectionChanged();
  return clean;
}
