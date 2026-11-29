import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions, type CameraType } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import * as FileSystem from "expo-file-system";
import * as ImageManipulator from "expo-image-manipulator";
import { useFocusEffect } from "@react-navigation/native";
import { canonicalizeSpecies, fetchSpeciesGuide, identifyBird } from "../api";
import { SF_COORDS } from "../config";
import { useCollection } from "../hooks/useCollection";
import type { BirdRarity, CaptureRecord, Coordinates, SkyfriendRecord } from "../types";
import type { SeenSpecies } from "../types";
import { Bird3DPreview } from "../components/Bird3DPreview";
import { CaptureCelebration } from "../components/CaptureCelebration";
import { applySpeciesCaptureCount, rarityForSpecies, speciesKeyAliases, xpForCapture, type SpeciesCountGroup } from "../utils/progression";
import { buildDailyQuests } from "../utils/quests";
import { shareCaptureWithMultiplayer } from "../utils/multiplayerShare";

type Props = { hint?: SeenSpecies; onHintConsumed?: () => void; onCaptureSaved?: (capture: { speciesCode?: string; commonName: string; sciName?: string | null; encounterId?: string }) => void };

interface CelebrationQuestUpdate {
  title: string;
  detail: string;
}

function questUpdatesForCapture(captures: CaptureRecord[], skyfriends: SkyfriendRecord[], speciesCaptureCounts: SpeciesCountGroup[], record: CaptureRecord): CelebrationQuestUpdate[] {
  const before = buildDailyQuests(captures, skyfriends, speciesCaptureCounts);
  const aliases = speciesKeyAliases(record.speciesCode, record.commonName, record.sciName, record.canonicalKey);
  const projectedCounts = applySpeciesCaptureCount(speciesCaptureCounts, aliases).groups;
  const after = buildDailyQuests([record, ...captures], skyfriends, projectedCounts);
  return after.flatMap((quest) => {
    const prior = before.find((entry) => entry.id === quest.id);
    if (!prior || quest.progress <= prior.progress) return [];
    return [{
      title: quest.title,
      detail: quest.completed && !prior.completed
        ? `Complete — claim +${quest.rewardXp} XP in Bird-dex`
        : `Progress ${quest.progress}/${quest.target}`,
    }];
  });
}

function normalizeName(value?: string | null): string {
  return value?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
}

function couldBeSpecies(species: SeenSpecies, result: { isBird: boolean; commonName: string | null; sciName: string | null; canonicalKey?: string }): boolean {
  if (!result.isBird) return false;
  if (!result.commonName && !result.sciName) return false;
  return sameSpecies(species, result.commonName, result.sciName, result.canonicalKey);
}

function sameSpecies(species: SeenSpecies, commonName?: string | null, sciName?: string | null, canonicalKey?: string | null): boolean {
  const common = normalizeName(commonName);
  const scientific = normalizeName(sciName);
  const canonical = normalizeName(canonicalKey);
  const speciesCanonical = normalizeName(species.canonicalKey);
  if (canonical && speciesCanonical) return canonical === speciesCanonical;
  return Boolean(
    (common && normalizeName(species.comName) === common)
    || (scientific && normalizeName(species.sciName) === scientific)
  );
}

async function normalizePhotoForCapture(uri: string, base64: string | null | undefined, width?: number, height?: number): Promise<{ uri: string; base64?: string | null }> {
  try {
    if (Platform.OS === "web") {
      const source = base64 ? `data:image/jpeg;base64,${base64}` : uri;
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new window.Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("Could not read photo"));
        element.src = source;
      });
      const scale = Math.min(1, 1600 / Math.max(image.naturalWidth || width || 1, image.naturalHeight || height || 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round((image.naturalWidth || width || 1) * scale));
      canvas.height = Math.max(1, Math.round((image.naturalHeight || height || 1) * scale));
      const context = canvas.getContext("2d");
      if (!context) return { uri, base64 };
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
      return { uri: dataUrl, base64: dataUrl.replace(/^data:image\/jpeg;base64,/, "") };
    }
    const longest = Math.max(width ?? 0, height ?? 0);
    const resize = longest > 1600
      ? [{ resize: (width ?? 0) >= (height ?? 0) ? { width: 1600 } : { height: 1600 } }]
      : [];
    const manipulated = await ImageManipulator.manipulateAsync(uri, resize, { compress: 0.78, format: ImageManipulator.SaveFormat.JPEG, base64: true });
    return { uri: manipulated.uri, base64: manipulated.base64 ?? base64 };
  } catch {
    return { uri, base64 };
  }
}

async function persistPhotoForCapture(uri: string, base64?: string | null): Promise<string> {
  if (uri.startsWith("data:")) return uri;
  if (Platform.OS === "web") {
    return base64 ? `data:image/jpeg;base64,${base64}` : uri;
  }
  try {
    const directory = `${FileSystem.documentDirectory}captures/`;
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);
    const extension = uri.toLowerCase().includes(".png") ? "png" : "jpg";
    const target = `${directory}${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;
    await FileSystem.copyAsync({ from: uri, to: target });
    return target;
  } catch {
    return uri;
  }
}

function exifTimeValue(value: unknown): [number, number, number] | undefined {
  if (typeof value === "string") {
    const match = value.match(/^(\d{1,2}):(\d{2}):(\d{2})/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
  }
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const parts = value.slice(0, 3).map((part) => {
    if (typeof part === "number") return part;
    if (part && typeof part === "object" && typeof (part as { numerator?: unknown }).numerator === "number" && typeof (part as { denominator?: unknown }).denominator === "number" && (part as { denominator: number }).denominator) {
      return (part as { numerator: number }).numerator / (part as { denominator: number }).denominator;
    }
    return Number.NaN;
  });
  return parts.every(Number.isFinite) ? [parts[0], parts[1], Math.floor(parts[2])] as [number, number, number] : undefined;
}

function sameAlternativeIdentity(alternative: { commonName: string; sciName?: string | null }, result: { commonName?: string | null; sciName?: string | null }): boolean {
  if (alternative.commonName.toLowerCase() !== result.commonName?.toLowerCase()) return false;
  const alternativeSci = alternative.sciName?.trim().toLowerCase();
  const resultSci = result.sciName?.trim().toLowerCase();
  if (!alternativeSci || !resultSci) return true;
  return alternativeSci === resultSci;
}

function dateFromExif(exif: unknown): string | undefined {
  if (!exif || typeof exif !== "object") return undefined;
  const record = exif as Record<string, unknown>;
  if (typeof record.GPSDateStamp === "string") {
    const dateMatch = record.GPSDateStamp.match(/^(\d{4}):(\d{2}):(\d{2})/);
    const time = exifTimeValue(record.GPSTimeStamp);
    if (dateMatch && time) {
      const utc = new Date(Date.UTC(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]), time[0], time[1], time[2]));
      if (!Number.isNaN(utc.getTime())) return utc.toISOString();
    }
  }
  const raw = record.DateTimeOriginal;
  const offset = record.OffsetTimeOriginal;
  if (typeof raw !== "string" || typeof offset !== "string" || !/^[+-]\d{2}:\d{2}$/.test(offset.trim())) return undefined;
  const match = raw.trim().match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return undefined;
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${offset.trim()}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function CaptureScreen({ hint, onHintConsumed, onCaptureSaved }: Props) {
  const insets = useSafeAreaInsets();
  const camera = useRef<CameraView>(null);
  const pendingAlternativeSelections = useRef(0);
  const photoVersion = useRef(0);
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraType, setCameraType] = useState<CameraType>("back");
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [photoBase64, setPhotoBase64] = useState<string | null>(null);
  const [photoTakenAt, setPhotoTakenAt] = useState<string>();
  const [result, setResult] = useState<Awaited<ReturnType<typeof identifyBird>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [selectingAlternative, setSelectingAlternative] = useState(false);
  const [alternativeSelected, setAlternativeSelected] = useState(false);
  const [savedPhotoUri, setSavedPhotoUri] = useState<string | null>(null);
  const { saveCapture, seenSpecies, captures, skyfriends, speciesCaptureCounts, refresh: refreshCollection } = useCollection();
  const [encounterHint, setEncounterHint] = useState<SeenSpecies | undefined>(hint);
  const [visualMode, setVisualMode] = useState<"reference" | "model">("reference");
  const [confirmingHonor, setConfirmingHonor] = useState(false);
  const [celebration, setCelebration] = useState<{
    commonName: string;
    sciName?: string | null;
    rarity: BirdRarity;
    xp: number;
    firstSpecies: boolean;
    verified: boolean;
    honorSystem: boolean;
    photoUri?: string | null;
    referenceImageUrl?: string;
    questUpdates?: CelebrationQuestUpdate[];
  }>();
  const previousHint = useRef<SeenSpecies | undefined>(hint);

  useFocusEffect(useCallback(() => {
    void refreshCollection();
  }, [refreshCollection]));

  useEffect(() => {
    const hintChanged = hint !== previousHint.current;
    previousHint.current = hint;
    if (hint) {
      setEncounterHint(hint);
      if (hintChanged) {
        setPhotoUri(null);
        setPhotoBase64(null);
        setPhotoTakenAt(undefined);
        setResult(null);
        setNotice(null);
        setConfirmingHonor(false);
      }
    } else if (!photoUri) {
      setEncounterHint(undefined);
    }
  }, [hint, photoUri]);

  const processPhoto = async (uri: string, base64?: string | null, takenAt?: string) => {
    photoVersion.current += 1;
    pendingAlternativeSelections.current = 0;
    setSelectingAlternative(false);
    setEncounterHint(hint);
    setPhotoUri(uri);
    setPhotoTakenAt(takenAt);
    setAlternativeSelected(false);
    setResult(null);
    setNotice(null);
    setSavedPhotoUri(null);
    setVisualMode("reference");
    setBusy(true);
    try {
      const encoded = base64 ?? await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      setPhotoBase64(encoded ?? null);
      setResult(await identifyBird(encoded, hint?.comName ? [hint.comName] : []));
    } catch {
      setNotice("Identification unavailable. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const chooseAlternative = async (alternative: { commonName: string; sciName?: string | null; confidence?: number }) => {
    if (!result || busy || pendingAlternativeSelections.current > 0) return;
    const version = photoVersion.current;
    pendingAlternativeSelections.current += 1;
    setSelectingAlternative(true);
    let canonicalKey: string | undefined;
    let canonicalSciName: string | undefined;
    let sciName = alternative.sciName ?? null;
    const [canonicalResults, guide] = await Promise.all([
      canonicalizeSpecies([{ commonName: alternative.commonName, sciName }]).catch(() => undefined),
      fetchSpeciesGuide({ commonName: alternative.commonName, sciName }).catch(() => undefined),
    ]);
    const canonical = canonicalResults?.[0];
    canonicalKey = canonical?.canonicalKey;
    canonicalSciName = canonical?.canonicalSciName;
    sciName = canonical?.canonicalSciName ?? sciName;
    if (photoVersion.current !== version) return;
    pendingAlternativeSelections.current = Math.max(0, pendingAlternativeSelections.current - 1);
    setSelectingAlternative(pendingAlternativeSelections.current > 0);
    setResult({
      ...result,
      isBird: true,
      commonName: alternative.commonName,
      sciName,
      canonicalKey,
      canonicalSciName,
      imageUrl: guide?.imageUrl,
      imageAttribution: guide?.imageUrl ? "Wikipedia" : undefined,
      confidence: alternative.confidence ?? result.confidence,
    });
    setAlternativeSelected(true);
    setNotice(`Using ${alternative.commonName} from the AI alternatives.`);
  };

  const takePhoto = async () => {
    const photo = await camera.current?.takePictureAsync({ base64: true, quality: 0.7, exif: true });
    if (photo?.uri) {
      const normalized = await normalizePhotoForCapture(photo.uri, photo.base64, photo.width, photo.height);
      await processPhoto(normalized.uri, normalized.base64, dateFromExif(photo.exif) ?? new Date().toISOString());
    }
  };

  const pickPhoto = async () => {
    const permissionResult = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permissionResult.granted) {
      setNotice("Photo permission needed. Allow library access or use the camera.");
      return;
    }
    const selected = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.7, exif: true });
    if (!selected.canceled && selected.assets[0]) {
      const asset = selected.assets[0];
      const normalized = await normalizePhotoForCapture(asset.uri, asset.base64, asset.width, asset.height);
      await processPhoto(normalized.uri, normalized.base64, dateFromExif(asset.exif));
    }
  };

  const speciesContext = () => {
    const encounterMatches = Boolean(encounterHint && result && couldBeSpecies(encounterHint, result));
    const resultMatches = result && (result.commonName || result.sciName)
      ? seenSpecies.find((species) => sameSpecies(species, result.commonName, result.sciName, result.canonicalKey))
      : undefined;
    return encounterMatches ? encounterHint ?? resultMatches : resultMatches;
  };

  const quickLogEncounter = async () => {
    if (!encounterHint || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      let location: Coordinates = SF_COORDS;
      try {
        const current = await Location.getCurrentPositionAsync({});
        location = { latitude: current.coords.latitude, longitude: current.coords.longitude };
      } catch { /* SF fallback is intentional */ }
      let contextSpecies = encounterHint;
      if (!contextSpecies.canonicalKey) {
        try {
          const [canonical] = await canonicalizeSpecies([{
            speciesCode: contextSpecies.speciesCode,
            comName: contextSpecies.comName,
            sciName: contextSpecies.sciName,
          }]);
          if (canonical?.canonicalKey) {
            contextSpecies = {
              ...contextSpecies,
              sciName: canonical.canonicalSciName ?? contextSpecies.sciName,
              canonicalKey: canonical.canonicalKey,
            };
          }
        } catch { /* Saving still works with legacy identity fallback. */ }
      }
      const rarity = rarityForSpecies(contextSpecies.speciesCode, contextSpecies.comName, contextSpecies.isNotable, contextSpecies.sciName, contextSpecies.canonicalKey, contextSpecies.frequency, contextSpecies.abundanceCount);
      const record = await saveCapture({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        speciesCode: contextSpecies.speciesCode,
        commonName: contextSpecies.comName,
        sciName: contextSpecies.sciName,
        canonicalKey: contextSpecies.canonicalKey,
        timestamp: new Date().toISOString(),
        location,
        rarity,
        verified: false,
        identificationSource: "honor",
      });
      void shareCaptureWithMultiplayer(record);
      const earnedXp = record.xpAwarded ?? 0;
      const questUpdates = questUpdatesForCapture(captures, skyfriends, speciesCaptureCounts, record);
      const firstSpecies = earnedXp > xpForCapture({ rarity, verified: false, speciesCode: contextSpecies.speciesCode, commonName: contextSpecies.comName, sciName: contextSpecies.sciName }, false);
      onCaptureSaved?.({ speciesCode: contextSpecies.speciesCode, commonName: contextSpecies.comName, sciName: contextSpecies.sciName, encounterId: contextSpecies.encounterId });
      setCelebration({
        commonName: contextSpecies.comName,
        sciName: contextSpecies.sciName,
        rarity,
        xp: earnedXp,
        firstSpecies,
        verified: false,
        honorSystem: true,
        questUpdates,
        ...(contextSpecies.imageUrl ? { referenceImageUrl: contextSpecies.imageUrl } : {}),
      });
      onHintConsumed?.();
    } catch {
      setNotice("Could not save this honor log. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const addToCollection = async () => {
    if (!result || !photoUri || saving || savedPhotoUri || pendingAlternativeSelections.current > 0) return;
    setSaving(true);
    try {
      let location: Coordinates = SF_COORDS;
      try {
        const current = await Location.getCurrentPositionAsync({});
        location = { latitude: current.coords.latitude, longitude: current.coords.longitude };
      } catch { /* SF fallback is intentional */ }
      let contextSpecies = speciesContext();
      if (contextSpecies && !contextSpecies.canonicalKey) {
        try {
          const [canonical] = await canonicalizeSpecies([{
            speciesCode: contextSpecies.speciesCode,
            comName: contextSpecies.comName,
            sciName: contextSpecies.sciName,
          }]);
          if (canonical?.canonicalKey) {
            contextSpecies = {
              ...contextSpecies,
              sciName: canonical.canonicalSciName ?? contextSpecies.sciName,
              canonicalKey: canonical.canonicalKey,
            };
          }
        } catch { /* Saving still works with legacy identity fallback. */ }
      }
      const canonicalKey = contextSpecies?.canonicalKey ?? result.canonicalKey;
      const sciName = contextSpecies?.canonicalKey
        ? contextSpecies.sciName
        : result.canonicalSciName ?? contextSpecies?.sciName ?? result.sciName;
      const commonName = contextSpecies?.comName ?? result.commonName ?? sciName ?? "Unidentified bird";
      const rarity = rarityForSpecies(contextSpecies?.speciesCode, commonName, contextSpecies?.isNotable, sciName, canonicalKey, contextSpecies?.frequency, contextSpecies?.abundanceCount);
      const verified = Boolean(!alternativeSelected && result.isBird && result.provider !== "heuristic" && (result.commonName || result.sciName));
      const persistentPhotoUri = await persistPhotoForCapture(photoUri, photoBase64);
      const record = await saveCapture({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        speciesCode: contextSpecies?.speciesCode,
        commonName,
        sciName,
        canonicalKey,
        photoUri: persistentPhotoUri,
        timestamp: new Date().toISOString(),
        ...(photoTakenAt ? { photoTakenAt } : {}),
        location,
        rarity,
        verified,
        identificationSource: alternativeSelected ? "user-override" : verified ? "ai" : contextSpecies ? "nearby-hint" : "ai",
        ...(alternativeSelected ? { identificationNote: "Observer selected this species from the AI alternatives before saving; the top AI read is not treated as verified.", identificationOverriddenAt: new Date().toISOString() } : {}),
      });
      void shareCaptureWithMultiplayer(record);
      const earnedXp = record.xpAwarded ?? 0;
      const questUpdates = questUpdatesForCapture(captures, skyfriends, speciesCaptureCounts, record);
      const firstSpecies = earnedXp > xpForCapture({ rarity, verified, speciesCode: contextSpecies?.speciesCode, commonName, sciName: contextSpecies?.sciName ?? result.sciName }, false);
      onCaptureSaved?.({ speciesCode: contextSpecies?.speciesCode, commonName, sciName: contextSpecies?.sciName ?? result.sciName, encounterId: contextSpecies?.encounterId });
      setCelebration({
        commonName,
        sciName,
        rarity,
        xp: earnedXp,
        firstSpecies,
        verified,
        honorSystem: false,
        photoUri: persistentPhotoUri,
        questUpdates,
      });
      setSavedPhotoUri(persistentPhotoUri);
      if (encounterHint) onHintConsumed?.();
    } catch {
      setNotice("Could not save this capture. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const contextSpecies = speciesContext();
  const resultCanonicalKey = contextSpecies?.canonicalKey ?? result?.canonicalKey;
  const resultSciName = contextSpecies?.canonicalKey
    ? contextSpecies.sciName
    : result?.canonicalSciName ?? contextSpecies?.sciName ?? result?.sciName;
  const resultName = contextSpecies?.comName ?? result?.commonName ?? resultSciName ?? "Unidentified bird";
  const resultRarity = rarityForSpecies(contextSpecies?.speciesCode, resultName, contextSpecies?.isNotable, resultSciName, resultCanonicalKey, contextSpecies?.frequency, contextSpecies?.abundanceCount);
  const referenceImageUrl = result?.imageUrl ?? contextSpecies?.imageUrl;
  const referenceImageAttribution = result?.imageUrl ? result.imageAttribution : undefined;
  const showReferenceImage = Boolean(referenceImageUrl && visualMode === "reference");
  const encounterMismatch = Boolean(encounterHint && result && (result.commonName || result.sciName) && !couldBeSpecies(encounterHint, result));
  const targetHintApplied = Boolean(encounterHint && contextSpecies === encounterHint);
  const targetHintUnverified = Boolean(targetHintApplied && (!result?.isBird || result.provider === "heuristic"));

  const closeCelebration = () => {
    setCelebration(undefined);
    setPhotoUri(null);
    setPhotoBase64(null);
    setResult(null);
    setSavedPhotoUri(null);
  };

  return <View style={styles.container}>
    {!photoUri
      ? permission?.granted
        ? <CameraView ref={camera} style={styles.camera} facing={cameraType} />
        : <View style={styles.noCamera}>
          <Text style={styles.title}>Camera access needed</Text>
          <Text style={styles.copy}>Allow camera access to photograph birds, or choose a photo from your library.</Text>
          <Pressable style={styles.button} onPress={() => void requestPermission()}><Text style={styles.buttonText}>Enable camera</Text></Pressable>
          <Pressable style={styles.secondary} onPress={() => void pickPhoto()}><Text style={styles.secondaryText}>Pick from library</Text></Pressable>
        </View>
      : <Image source={{ uri: photoUri }} style={styles.camera} />}
    <View style={[styles.controls, { paddingBottom: insets.bottom + 20 }]}>
      {!photoUri && encounterHint && <View style={styles.targetBanner}>
        {encounterHint.imageUrl ? <Image source={{ uri: encounterHint.imageUrl }} style={styles.targetImage} /> : null}
        <View style={styles.targetCopy}>
          <Text style={styles.targetLabel}>Target encounter</Text>
          <Text style={styles.targetName}>{encounterHint.comName}</Text>
        </View>
        <Pressable accessibilityLabel={`Honor log ${encounterHint.comName}`} disabled={saving} style={[styles.honorButton, saving && styles.disabledButton]} onPress={() => setConfirmingHonor(true)}>
          <Text style={styles.honorButtonText}>{saving ? "Logging…" : "I saw it"}</Text>
        </Pressable>
      </View>}
      {!photoUri && encounterHint && confirmingHonor && <View style={styles.honorConfirm}>
        <Text style={styles.honorConfirmText}>Log {encounterHint.comName} without a photo?</Text>
        <View style={styles.honorConfirmActions}>
          <Pressable accessibilityRole="button" style={styles.honorCancel} onPress={() => setConfirmingHonor(false)}><Text style={styles.honorCancelText}>Cancel</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={saving} style={[styles.honorConfirmButton, saving && styles.disabledButton]} onPress={() => { setConfirmingHonor(false); void quickLogEncounter(); }}><Text style={styles.honorConfirmButtonText}>{saving ? "Logging…" : "Log sighting"}</Text></Pressable>
        </View>
      </View>}
      {!photoUri && permission?.granted && <View style={styles.captureActions}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Switch to ${cameraType === "back" ? "front" : "back"} camera`} style={styles.flipButton} onPress={() => setCameraType((current) => current === "back" ? "front" : "back")}><Text style={styles.flipButtonText}>Flip</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Take bird photo" style={styles.shutter} onPress={() => void takePhoto()}><Text style={styles.shutterText}>●</Text></Pressable>
        <View style={styles.flipSpacer} />
      </View>}
      {photoUri && <View style={styles.buttonRow}><Pressable style={[styles.button, styles.flexButton]} onPress={() => { setPhotoUri(null); setPhotoBase64(null); setResult(null); setSavedPhotoUri(null); }}><Text style={styles.buttonText}>Try another</Text></Pressable><Pressable style={[styles.secondaryDark, styles.flexButton]} onPress={() => void pickPhoto()}><Text style={styles.lightText}>Library</Text></Pressable></View>}
      {busy && <ActivityIndicator color="#fff" />}
      {result && !busy && <View style={styles.result}>
        {(result.isBird || contextSpecies) ? (
          showReferenceImage && referenceImageUrl
            ? <View style={styles.referenceWrap}>
              <Image source={{ uri: referenceImageUrl }} style={styles.referenceImage} resizeMode="cover" />
              <Text numberOfLines={2} style={styles.referenceCaption}>{referenceImageAttribution ? `Reference photo · ${referenceImageAttribution}` : "Real species reference photo"}</Text>
            </View>
            : <Bird3DPreview commonName={resultName} rarity={resultRarity} height={118} />
        ) : null}
        {referenceImageUrl && (result.isBird || contextSpecies) ? <Pressable accessibilityLabel={visualMode === "reference" ? "View stylized 3D bird model" : "View real species reference photo"} style={styles.visualToggle} onPress={() => setVisualMode((mode) => mode === "reference" ? "model" : "reference")}>
          <Text style={styles.visualToggleText}>{visualMode === "reference" ? "View 3D model" : "View real species photo"}</Text>
        </Pressable> : null}
        {result.isBird || contextSpecies ? <Text style={[styles.rarity, { color: resultRarity === "legendary" ? "#ffd45e" : "#bde8c9" }]}>{resultRarity.toUpperCase()} ENCOUNTER</Text> : null}
        <Text style={styles.resultTitle}>{resultName !== "Unidentified bird" ? resultName : result.provider === "heuristic" ? "Unverified photo" : "Unable to identify as a bird"}</Text>
        {encounterMismatch
          ? <Text style={styles.confidence}>Model suggests {result?.commonName}, not target {encounterHint?.comName}.</Text>
          : targetHintUnverified
            ? <Text style={styles.confidence}>Using nearby species hint — not model-verified</Text>
            : result.isBird
            ? <><Text style={styles.scientific}>{resultSciName ?? "Scientific name unknown"}</Text><Text style={styles.confidence}>{result.provider === "heuristic" ? "Unverified identification" : `${Math.round(result.confidence * 100)}% confidence`}</Text></>
            : <Text style={styles.confidence}>No species identified. You can save this as an unidentified photo.</Text>}
        {result.reasoning ? <Text numberOfLines={3} style={styles.reasoning}>AI notes for the initial identification: {result.reasoning}</Text> : null}
        {result.alternatives?.filter((alternative) => !sameAlternativeIdentity(alternative, result)).length ? <View style={styles.alternativesWrap}>
          <Text style={styles.alternativesLabel}>Other possibilities</Text>
          <View style={styles.alternativesRow}>{result.alternatives.filter((alternative) => !sameAlternativeIdentity(alternative, result)).map((alternative) => <Pressable key={`${alternative.commonName}:${alternative.sciName ?? ""}`} accessibilityRole="button" accessibilityLabel={`Use alternative ${alternative.commonName}`} disabled={selectingAlternative} style={[styles.alternativeChip, selectingAlternative && styles.disabledButton]} onPress={() => void chooseAlternative(alternative)}>
            <Text style={styles.alternativeText}>{alternative.commonName}</Text>
          </Pressable>)}</View>
        </View> : null}
        <Pressable disabled={saving || selectingAlternative || Boolean(savedPhotoUri)} style={[styles.button, (saving || selectingAlternative || Boolean(savedPhotoUri)) && styles.disabledButton]} onPress={() => void addToCollection()}><Text style={styles.buttonText}>{savedPhotoUri ? "Added to collection" : targetHintApplied || result.isBird ? "Add to collection" : "Save unidentified photo"}</Text></Pressable>
      </View>}
      {notice && <Text style={styles.notice}>{notice}</Text>}
    </View>
    {celebration ? <CaptureCelebration {...celebration} onClose={closeCelebration} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#101814" },
  camera: { flex: 1 },
  noCamera: { flex: 1, padding: 28, justifyContent: "center", alignItems: "center", gap: 14 },
  controls: { padding: 20, alignItems: "center", gap: 12 },
  captureActions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: "100%", maxWidth: 390 },
  flipButton: { width: 54, height: 54, borderRadius: 27, alignItems: "center", justifyContent: "center", backgroundColor: "#254434", borderWidth: 1, borderColor: "#52735f" },
  flipButtonText: { color: "#e2f0e6", fontSize: 12, fontWeight: "900" },
  flipSpacer: { width: 54, height: 54 },
  shutter: { width: 72, height: 72, borderRadius: 36, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
  shutterText: { color: "#2f7d5b", fontSize: 50, lineHeight: 50 },
  center: { flex: 1, padding: 28, justifyContent: "center", alignItems: "center", gap: 14 },
  title: { fontSize: 24, fontWeight: "700", color: "#d7e8da" },
  copy: { textAlign: "center", color: "#c9ddce", lineHeight: 22 },
  button: { minHeight: 44, backgroundColor: "#2f7d5b", paddingHorizontal: 18, paddingVertical: 12, borderRadius: 10, justifyContent: "center" },
  buttonText: { color: "#fff", fontWeight: "700" },
  disabledButton: { opacity: 0.58 },
  secondary: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, backgroundColor: "#e2eee5", justifyContent: "center" },
  secondaryText: { color: "#173c2b", fontWeight: "700" },
  secondaryDark: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, backgroundColor: "#2f7d5b", justifyContent: "center" },
  lightText: { color: "#fff" },
  result: { width: "100%", maxWidth: 390, alignItems: "center", gap: 5 },
  referenceWrap: { width: "100%", height: 118, borderRadius: 14, overflow: "hidden", backgroundColor: "#18291f" },
  referenceImage: { width: "100%", height: "100%" },
  referenceCaption: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: "rgba(5,16,10,.62)", color: "#d7e8da", fontSize: 9, fontWeight: "700", textAlign: "center" },
  visualToggle: { minHeight: 32, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: "#213f2e", borderWidth: 1, borderColor: "#4e8061" },
  visualToggleText: { color: "#d7e8da", fontSize: 11, fontWeight: "800" },
  buttonRow: { flexDirection: "row", gap: 8, width: "100%", maxWidth: 390 },
  flexButton: { flex: 1, alignItems: "center" },
  rarity: { fontSize: 11, fontWeight: "900", letterSpacing: 1.1 },
  resultTitle: { color: "#fff", fontSize: 21, fontWeight: "700" },
  scientific: { color: "#c9ddce", fontStyle: "italic" },
  confidence: { color: "#d7e8da" },
  reasoning: { color: "#aac4b2", fontSize: 11, lineHeight: 15, textAlign: "center" },
  alternativesWrap: { width: "100%", alignItems: "center", gap: 4 },
  alternativesLabel: { color: "#9fc7ad", fontSize: 10, fontWeight: "900", textTransform: "uppercase", letterSpacing: .7 },
  alternativesRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 },
  alternativeChip: { minHeight: 32, borderRadius: 16, paddingHorizontal: 10, justifyContent: "center", backgroundColor: "#244432", borderWidth: 1, borderColor: "#52735f" },
  alternativeText: { color: "#e2f0e6", fontSize: 11, fontWeight: "800" },
  targetBanner: { width: "100%", maxWidth: 390, minHeight: 58, borderRadius: 14, backgroundColor: "#1d3529", borderWidth: 1, borderColor: "#3f6a51", flexDirection: "row", alignItems: "center", padding: 8, gap: 10 },
  targetImage: { width: 42, height: 42, borderRadius: 21, backgroundColor: "#dce6df" },
  targetCopy: { flex: 1, minWidth: 0 },
  targetLabel: { color: "#9fc7ad", fontSize: 10, fontWeight: "900", letterSpacing: 1, textTransform: "uppercase" },
  targetName: { color: "#fff", fontSize: 16, fontWeight: "800", marginTop: 1 },
  honorButton: { minHeight: 38, paddingHorizontal: 12, borderRadius: 19, backgroundColor: "#f2cf5b", alignItems: "center", justifyContent: "center" },
  honorButtonText: { color: "#263019", fontSize: 12, fontWeight: "900" },
  honorConfirm: { position: "absolute", left: 20, right: 20, bottom: 112, zIndex: 5, maxWidth: 390, borderRadius: 14, backgroundColor: "#17281f", borderWidth: 1, borderColor: "#577457", padding: 12, gap: 10 },
  honorConfirmText: { color: "#e5f0e7", fontSize: 14, fontWeight: "700", textAlign: "center" },
  honorConfirmActions: { flexDirection: "row", gap: 8 },
  honorCancel: { flex: 1, minHeight: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: "#294232" },
  honorCancelText: { color: "#d7e8da", fontWeight: "800" },
  honorConfirmButton: { flex: 1, minHeight: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: "#f2cf5b" },
  honorConfirmButtonText: { color: "#263019", fontWeight: "900" },
  notice: { color: "#ffd0a8", fontWeight: "700", textAlign: "center" },
});
