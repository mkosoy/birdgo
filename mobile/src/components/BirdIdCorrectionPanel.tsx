import { useEffect, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as FileSystem from "expo-file-system";
import { canonicalizeSpecies, compareBirdIdentification, identifyBird } from "../api";
import { updateCaptureIdentification } from "../store/collection";
import { rarityForSpecies } from "../utils/progression";
import type { BirdComparisonResult, CaptureRecord, IdentificationResult } from "../types";

interface CorrectionAssessment {
  result: BirdComparisonResult;
  proposedName: string;
  proposedSciName?: string | null;
  canonicalKey?: string;
  speciesCode?: string;
}

function cleanBase64(dataUrl: string): string {
  return dataUrl.includes(";base64,") ? dataUrl.slice(dataUrl.indexOf(";base64,") + 8) : dataUrl;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read photo"));
    reader.onerror = () => reject(new Error("Could not read photo"));
    reader.readAsDataURL(blob);
  });
}

async function readPhotoBase64(photoUri: string): Promise<string> {
  if (photoUri.startsWith("data:")) return cleanBase64(photoUri);
  if (Platform.OS === "web") {
    const response = await fetch(photoUri);
    if (!response.ok) throw new Error("Could not read saved photo");
    return cleanBase64(await blobToDataUrl(await response.blob()));
  }
  return FileSystem.readAsStringAsync(photoUri, { encoding: FileSystem.EncodingType.Base64 });
}

function assessmentCopy(assessment: CorrectionAssessment): string {
  if (assessment.result.assessment === "current") return "AI leans toward the current ID";
  if (assessment.result.assessment === "proposed") return "AI agrees with your suggestion";
  return "AI is uncertain";
}

export function BirdIdCorrectionPanel({ capture, onCorrected }: { capture: CaptureRecord; onCorrected: (capture: CaptureRecord) => void }) {
  const [proposedInput, setProposedInput] = useState("");
  const [assessment, setAssessment] = useState<CorrectionAssessment>();
  const [recheck, setRecheck] = useState<IdentificationResult>();
  const [recheckedProposal, setRecheckedProposal] = useState<{ name: string; sciName?: string | null; canonicalKey?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const proposedName = assessment?.proposedName ?? proposedInput.trim();

  useEffect(() => {
    setProposedInput("");
    setAssessment(undefined);
    setRecheck(undefined);
    setRecheckedProposal(undefined);
    setError(undefined);
    setNotice(undefined);
  }, [capture.id]);

  const resolveProposal = async () => {
    const raw = proposedInput.trim();
    if (!raw) throw new Error("Enter the species you think this is.");
    const [canonical] = await canonicalizeSpecies([{ commonName: raw }]).catch(() => []);
    const remembered = recheckedProposal?.name.toLowerCase() === raw.toLowerCase() ? recheckedProposal : undefined;
    return {
      proposedName: raw,
      proposedSciName: canonical?.canonicalSciName ?? canonical?.sciName ?? remembered?.sciName ?? null,
      canonicalKey: canonical?.canonicalKey ?? remembered?.canonicalKey,
      speciesCode: canonical?.speciesCode,
    };
  };

  const checkId = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      if (!capture.photoUri) throw new Error("AI comparison needs the saved observation photo.");
      const proposal = await resolveProposal();
      const imageBase64 = await readPhotoBase64(capture.photoUri);
      const result = await compareBirdIdentification({
        imageBase64,
        currentName: capture.commonName,
        proposedName: proposal.proposedName,
        hints: [],
      });
      setAssessment({ result, ...proposal });
    } catch (checkError) {
      setAssessment(undefined);
      setError(checkError instanceof Error ? checkError.message : "Could not compare this bird ID right now.");
    } finally {
      setBusy(false);
    }
  };

  const runRecheck = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      if (!capture.photoUri) throw new Error("AI re-check needs the saved observation photo.");
      const imageBase64 = await readPhotoBase64(capture.photoUri);
      const result = await identifyBird(imageBase64, []);
      setRecheck(result);
      const resultName = result.commonName ?? result.sciName;
      setNotice(resultName && resultName.toLowerCase() !== capture.commonName.toLowerCase()
        ? `Fresh AI read suggests ${resultName}. Review it below before using it.`
        : "Fresh AI read still points toward the current ID or remains uncertain.");
    } catch (recheckError) {
      setRecheck(undefined);
      setError(recheckError instanceof Error ? recheckError.message : "Could not re-check this bird ID right now.");
    } finally {
      setBusy(false);
    }
  };

  const useRecheckedSpecies = (name: string, sciName?: string | null, canonicalKey?: string) => {
    setProposedInput(name);
    setRecheckedProposal({ name, sciName, canonicalKey });
    setAssessment(undefined);
    setNotice(`Review ${name}, compare it with AI if desired, then save the correction.`);
  };

  const saveCorrection = async () => {
    if (busy || !proposedName) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const proposal = assessment ?? await resolveProposal();
      const sciName = proposal.proposedSciName ?? null;
      const recheckPrimary = recheck?.commonName?.toLowerCase() === proposal.proposedName.toLowerCase();
      const recheckAlternative = !recheckPrimary && recheck?.alternatives?.some((alternative) => alternative.commonName.toLowerCase() === proposal.proposedName.toLowerCase());
      const provenanceNote = assessment
        ? `${assessmentCopy(assessment)}. ${assessment.result.explanation}`
        : recheckPrimary && recheck
          ? `Fresh AI re-check suggested this species${recheck.reasoning ? `: ${recheck.reasoning}` : "."}`
          : recheckAlternative
            ? "Fresh AI re-check listed this species as an alternative possibility."
            : "Manually corrected by the observer without AI comparison.";
      const updated = await updateCaptureIdentification(capture.id, {
        speciesCode: proposal.speciesCode,
        commonName: proposal.proposedName,
        sciName,
        canonicalKey: proposal.canonicalKey,
        rarity: rarityForSpecies(undefined, proposal.proposedName, false, sciName, proposal.canonicalKey),
        identificationSource: "user-override",
        identificationNote: provenanceNote,
        identificationOverriddenAt: new Date().toISOString(),
      });
      if (!updated) throw new Error("Could not find that observation record.");
      setNotice(`Saved as ${updated.commonName}.`);
      onCorrected(updated);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save this correction.");
    } finally {
      setBusy(false);
    }
  };

  return <View style={styles.panel}>
    <Text style={styles.title}>Check or correct this ID</Text>
    <Text style={styles.copy}>Current ID: {capture.commonName}. Suggest another species; AI compares visible field marks and explains the disagreement. You can still override it.</Text>
    {!capture.photoUri ? <Text style={styles.warning}>No photo is attached, so AI cannot re-check this record. Manual correction is still available.</Text> : null}
    <TextInput value={proposedInput} onChangeText={(value) => { setProposedInput(value); setRecheckedProposal(undefined); setAssessment(undefined); setNotice(undefined); }} placeholder="Species you think this is" placeholderTextColor="#789086" style={styles.input} autoCapitalize="words" />
    {capture.photoUri ? <Pressable accessibilityRole="button" accessibilityLabel="Re-run bird identification" disabled={busy} style={[styles.recheckButton, busy && styles.disabled]} onPress={() => void runRecheck()}>
      {busy && !assessment && !recheck ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Run AI ID again</Text>}
    </Pressable> : null}
    {recheck ? <View style={styles.assessmentCard}>
      <Text style={styles.assessmentTitle}>Fresh AI read: {recheck.commonName ?? recheck.sciName ?? "Uncertain"} · {Math.round(recheck.confidence * 100)}%</Text>
      {recheck.reasoning ? <Text style={styles.assessmentCopy}>{recheck.reasoning}</Text> : null}
      {recheck.commonName && recheck.commonName.toLowerCase() !== capture.commonName.toLowerCase() ? <Pressable accessibilityRole="button" accessibilityLabel={`Use fresh ID ${recheck.commonName}`} style={styles.inlineUseButton} onPress={() => useRecheckedSpecies(recheck.commonName ?? "", recheck.canonicalSciName ?? recheck.sciName, recheck.canonicalKey)}>
        <Text style={styles.secondaryButtonText}>Use this species</Text>
      </Pressable> : null}
      {recheck.alternatives?.length ? <View style={styles.alternativesRow}>{recheck.alternatives.filter((alternative) => alternative.commonName.toLowerCase() !== capture.commonName.toLowerCase() || Boolean(alternative.sciName && capture.sciName && alternative.sciName.toLowerCase() !== capture.sciName.toLowerCase())).map((alternative) => <Pressable key={alternative.commonName} accessibilityRole="button" accessibilityLabel={`Use alternative ${alternative.commonName}`} style={styles.inlineUseButton} onPress={() => useRecheckedSpecies(alternative.commonName, alternative.sciName)}>
        <Text style={styles.secondaryButtonText}>{alternative.commonName}</Text>
      </Pressable>)}</View> : null}
    </View> : null}
    {proposedInput.trim() && capture.photoUri ? <Pressable accessibilityRole="button" accessibilityLabel="Compare bird identification" disabled={busy} style={[styles.checkButton, busy && styles.disabled]} onPress={() => void checkId()}>
      {busy && !assessment ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{assessment ? "Check again" : "Check ID with AI"}</Text>}
    </Pressable> : null}
    {assessment ? <View style={styles.assessmentCard}>
      <Text style={styles.assessmentTitle}>{assessmentCopy(assessment)} · {Math.round(assessment.result.confidence * 100)}%</Text>
      <Text style={styles.assessmentCopy}>{assessment.result.explanation}</Text>
      {assessment.result.keyDifferences.map((difference) => <Text key={difference} style={styles.difference}>• {difference}</Text>)}
    </View> : null}
    {proposedInput.trim() ? <Pressable accessibilityRole="button" accessibilityLabel={`Save correction as ${proposedName}`} disabled={busy} style={[styles.saveButton, busy && styles.disabled]} onPress={() => void saveCorrection()}>
      <Text style={styles.buttonText}>{assessment?.result.assessment === "current" ? `Override AI — save as ${proposedName}` : `Save as ${proposedName}`}</Text>
    </Pressable> : null}
    {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    {error ? <Text style={styles.error}>{error}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  panel: { marginTop: 12, borderRadius: 14, padding: 12, backgroundColor: "#eef6ef", gap: 8 },
  title: { color: "#173c2b", fontWeight: "900", fontSize: 14 },
  copy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  warning: { color: "#7b6b32", fontSize: 12, lineHeight: 16, fontWeight: "700" },
  input: { minHeight: 42, borderRadius: 10, paddingHorizontal: 11, backgroundColor: "#ffffff", color: "#173c2b", fontSize: 13 },
  checkButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#2f7d5b" },
  recheckButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#4b7d95" },
  inlineUseButton: { minHeight: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: "#dcebdd", paddingHorizontal: 9 },
  secondaryButtonText: { color: "#173c2b", fontWeight: "900", fontSize: 11 },
  alternativesRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  saveButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#173c2b", paddingHorizontal: 12 },
  disabled: { opacity: 0.6 },
  buttonText: { color: "#fff", fontWeight: "900", fontSize: 12, textAlign: "center" },
  assessmentCard: { borderRadius: 10, padding: 10, backgroundColor: "#ffffff", gap: 5 },
  assessmentTitle: { color: "#173c2b", fontWeight: "900", fontSize: 12 },
  assessmentCopy: { color: "#40584a", fontSize: 12, lineHeight: 17 },
  difference: { color: "#52665a", fontSize: 11.5, lineHeight: 16 },
  notice: { color: "#2f7d5b", fontSize: 12, fontWeight: "800" },
  error: { color: "#9a3d3d", fontSize: 12, fontWeight: "700" },
});
