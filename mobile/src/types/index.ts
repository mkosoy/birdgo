export type TrainerAccessory = "none" | "cap" | "visor" | "hood";

export interface TrainerProfile {
  name: string;
  avatarColor: string;
  accentColor: string;
  accessory: TrainerAccessory;
  avatarImage?: string;
  bio?: string;
}

export interface MultiplayerProfile {
  playerId: string;
  displayName: string;
  avatarColor: string;
  accentColor: string;
  accessory: TrainerAccessory;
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

export type WeatherCondition = "clear" | "cloudy" | "rain" | "snow" | "fog" | "storm";

export interface WeatherAtmosphere {
  condition: WeatherCondition;
  temperatureC?: number;
  isDay?: boolean;
}

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface EbirdObservation extends Coordinates {
  speciesCode: string;
  comName?: string;
  sciName?: string;
  sourceSciName?: string;
  canonicalKey?: string;
  locId?: string;
  locName?: string;
  obsDt?: string;
  obsValid?: boolean;
  obsReviewed?: boolean;
  locationPrivate?: boolean;
  howMany?: number;
  isNotable?: boolean;
  imageUrl?: string;
  audioUrl?: string;
  audioStartTime?: number;
  audioEndTime?: number;
  evidenceCount?: number;
  subId?: string;
  obsId?: string;
  source?: string;
  virtual?: boolean;
  prismatic?: boolean;
  frequency?: number;
  reportCount?: number;
  abundanceCount?: number;
  rarity?: BirdRarity;
}

export interface BirdAbundance {
  scientificName: string;
  commonName?: string;
  count: number;
}

export type BirdRarity = "common" | "uncommon" | "rare" | "epic" | "legendary";

export interface SeenSpecies {
  speciesCode: string;
  comName: string;
  sciName?: string;
  canonicalKey?: string;
  location?: Coordinates;
  isNotable?: boolean;
  imageUrl?: string;
  encounterId?: string;
  virtual?: boolean;
  frequency?: number;
  abundanceCount?: number;
}

export interface TaxonomyEntry {
  speciesCode: string;
  comName: string;
  sciName: string;
}

export interface CaptureRecord {
  id: string;
  speciesCode?: string;
  commonName: string;
  sciName?: string | null;
  canonicalKey?: string;
  photoUri?: string;
  photoEvidenceProvided?: boolean;
  timestamp: string;
  photoTakenAt?: string;
  location: Coordinates;
  rarity?: BirdRarity;
  verified?: boolean;
  xpAwarded?: number;
  identificationSource?: "ai" | "nearby-hint" | "honor" | "user-override";
  identificationNote?: string;
  identificationOverriddenAt?: string;
}

export interface IdentificationResult {
  isBird: boolean;
  commonName: string | null;
  sciName: string | null;
  canonicalKey?: string;
  canonicalSciName?: string;
  confidence: number;
  provider: string;
  reasoning?: string;
  alternatives?: Array<{ commonName: string; sciName?: string | null; confidence?: number }>;
  imageUrl?: string;
  imageAttribution?: string;
}

export interface BirdComparisonResult {
  assessment: "current" | "proposed" | "uncertain";
  confidence: number;
  explanation: string;
  keyDifferences: string[];
  provider: string;
}

export interface SkyfriendRecord {
  id: string;
  encounterId?: string;
  speciesCode?: string;
  commonName: string;
  sciName?: string | null;
  canonicalKey?: string;
  timestamp: string;
  location: Coordinates;
  rarity?: BirdRarity;
  imageUrl?: string;
  variant?: "prismatic";
}

export interface CanonicalSpeciesResult {
  speciesCode?: string;
  comName?: string;
  commonName?: string;
  sciName?: string | null;
  canonicalKey?: string;
  canonicalSciName?: string;
}

export interface SpeciesGuideSound {
  id: string;
  title: string;
  url: string;
  descriptionUrl?: string;
  recordist?: string;
  license?: string;
  durationSeconds?: number;
  recordingType?: string;
  description?: string;
  source?: string;
}

export interface SpeciesGuide {
  summary?: string;
  summaryUrl?: string;
  imageUrl?: string;
  sounds: SpeciesGuideSound[];
  sources: {
    encyclopedia?: string;
    audio?: string;
  };
}

export interface ChecklistNotes {
  speciesComment?: string;
  checklistComment?: string;
  howMany?: string;
  mediaCount?: number;
}

export interface HuntWeather {
  temperatureC: number;
  precipitationMm: number;
  weatherCode: number;
  condition: string;
  windSpeedKph: number;
  isDay: boolean;
  observedAt?: string;
}
