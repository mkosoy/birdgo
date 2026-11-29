import { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { CaptureRecord } from "../types";
import { connectInaturalist, disconnectInaturalist, inaturalistConfigured, inaturalistPostForCapture, loadInaturalistSession, postCaptureToInaturalist, hasReliableSightingLocation, type InaturalistSession } from "../utils/inaturalist";

export function InaturalistPanel({ capture }: { capture: CaptureRecord }) {
  const [session, setSession] = useState<InaturalistSession>();
  const [posted, setPosted] = useState<{ observationId: number; url: string; postedAt: string }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    let active = true;
    void Promise.all([loadInaturalistSession(), inaturalistPostForCapture(capture.id)]).then(([loadedSession, existing]) => {
      if (!active) return;
      setSession(loadedSession);
      setPosted(existing);
    });
    return () => { active = false; };
  }, [capture.id]);

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const next = await connectInaturalist();
      if (next) setSession(next);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not connect iNaturalist.");
    } finally {
      setBusy(false);
    }
  };

  const post = async () => {
    if (!session || busy || !reliableLocation) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const result = await postCaptureToInaturalist(session, capture);
      setPosted({ observationId: result.observationId, url: result.url, postedAt: new Date().toISOString() });
      setMessage(result.photoUploaded ? "Posted to iNaturalist with the saved photo." : "Posted to iNaturalist. The photo could not be attached.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not post this observation.");
    } finally {
      setBusy(false);
    }
  };

  const reliableLocation = hasReliableSightingLocation(capture);

  const copyEbirdDetails = async () => {
    if (!reliableLocation) {
      setMessage("This observation does not have reliable device GPS, so its location should not be exported as a community-science sighting.");
      return;
    }
    const lines = [
      `${capture.commonName}${capture.sciName ? ` (${capture.sciName})` : ""} — 1 individual`,
      `Observed: ${new Date(capture.photoTakenAt ?? capture.timestamp).toLocaleString()}${capture.photoTakenAt ? "" : " (BirdGo save time; original photo time unavailable)"}`,
      `Coordinates: ${capture.location.latitude.toFixed(5)}, ${capture.location.longitude.toFixed(5)}`,
      "Notes: Recorded with BirdGo. eBird requires checklist effort/protocol details; review before submitting.",
    ];
    await Clipboard.setStringAsync(lines.join("\n"));
    setMessage("eBird checklist details copied. eBird does not offer a public observation-posting API, so finish the checklist manually in eBird.");
    void Linking.openURL("https://ebird.org/submit");
  };

  return <View style={styles.panel}>
    <Text style={styles.title}>Community records</Text>
    <Text style={styles.copy}>Contribute this observation beyond BirdGo. eBird requires manual checklist entry; iNaturalist supports direct per-user posting after you connect it; its public coordinates are obscured.</Text>
    {!reliableLocation ? <Text style={styles.locationWarning}>Device GPS was unavailable when this was saved, so community-science export is disabled rather than publishing a fallback location.</Text> : null}
    <Pressable accessibilityRole="button" accessibilityLabel={`Copy ${capture.commonName} eBird checklist details`} disabled={!reliableLocation} style={[styles.ebirdButton, !reliableLocation && styles.disabled]} onPress={() => void copyEbirdDetails()}>
      <Text style={styles.secondaryText}>Copy details + open eBird</Text>
    </Pressable>
    {inaturalistConfigured() ? <>
    <Text style={styles.inatTitle}>iNaturalist</Text>
    {posted ? <View style={styles.postedBox}>
      <Text style={styles.postedText}>Posted as iNaturalist observation #{posted.observationId}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Open iNaturalist observation" style={styles.secondaryButton} onPress={() => void Linking.openURL(posted.url)}>
        <Text style={styles.secondaryText}>Open observation</Text>
      </Pressable>
    </View> : session ? <Pressable accessibilityRole="button" accessibilityLabel={`Post ${capture.commonName} to iNaturalist`} disabled={busy || !reliableLocation} style={[styles.button, (busy || !reliableLocation) && styles.disabled]} onPress={() => void post()}>
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Post this sighting</Text>}
    </Pressable> : <Pressable accessibilityRole="button" accessibilityLabel="Connect iNaturalist" disabled={busy} style={[styles.button, busy && styles.disabled]} onPress={() => void connect()}>
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Connect iNaturalist</Text>}
    </Pressable>}
    </> : <Text style={styles.unconfigured}>iNaturalist connection is not configured in this build yet.</Text>}
    {session ? <Pressable accessibilityRole="button" accessibilityLabel="Disconnect iNaturalist" onPress={() => { void disconnectInaturalist().then(() => setSession(undefined)); }}>
      <Text style={styles.disconnect}>Disconnect iNaturalist</Text>
    </Pressable> : null}
    {message ? <Text style={styles.message}>{message}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  panel: { marginTop: 12, borderRadius: 14, padding: 12, backgroundColor: "#f1f5ee", gap: 8 },
  title: { color: "#173c2b", fontWeight: "900", fontSize: 14 },
  copy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  button: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#2f7d5b", paddingHorizontal: 12 },
  secondaryButton: { minHeight: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "#dcebdd", paddingHorizontal: 10 },
  ebirdButton: { minHeight: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: "#dcebdd", paddingHorizontal: 10 },
  inatTitle: { color: "#173c2b", fontWeight: "900", fontSize: 12, marginTop: 4 },
  unconfigured: { color: "#728176", fontSize: 11, lineHeight: 15 },
  locationWarning: { color: "#80612f", fontSize: 11, lineHeight: 15, fontWeight: "700" },
  disabled: { opacity: 0.6 },
  buttonText: { color: "#fff", fontWeight: "900", fontSize: 12 },
  secondaryText: { color: "#173c2b", fontWeight: "900", fontSize: 12 },
  postedBox: { gap: 7 },
  postedText: { color: "#2f5c45", fontWeight: "800", fontSize: 12 },
  disconnect: { color: "#60766a", fontSize: 11, fontWeight: "700", textAlign: "center" },
  message: { color: "#52665a", fontSize: 12, lineHeight: 16 },
});
