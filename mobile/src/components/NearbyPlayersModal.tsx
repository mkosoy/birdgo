import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NearbyPlayer } from "../types";
import { TrainerAvatar } from "./TrainerAvatar";
import { FriendInvitePanel } from "./FriendInvitePanel";
import { loadMultiplayerAccountSession, type MultiplayerAccountSession } from "../store/accountAuth";
import { accountSignInConfigured, signInWithProvider } from "../utils/accountAuth";

function minutesAgo(timestamp: string): string {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return "recently";
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 1) return "active now";
  if (minutes < 60) return `active ${minutes}m ago`;
  return `active ${Math.floor(minutes / 60)}h ago`;
}

function captureAge(timestamp: string): string {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return "recently";
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / (24 * 60))}d ago`;
}

export function NearbyPlayersModal({ players, onClose, onHidePlayer }: { players: NearbyPlayer[]; onClose: () => void; onHidePlayer?: (player: NearbyPlayer) => void }) {
  const [expandedPlayerId, setExpandedPlayerId] = useState<string>();
  const [account, setAccount] = useState<MultiplayerAccountSession>();
  const [authBusy, setAuthBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadMultiplayerAccountSession().then((session) => { if (!cancelled) setAccount(session); });
    return () => { cancelled = true; };
  }, []);

  const signIn = async (provider: "google" | "apple") => {
    if (authBusy) return;
    setAuthBusy(true);
    try {
      const session = await signInWithProvider(provider);
      if (session) setAccount(session);
    } finally {
      setAuthBusy(false);
    }
  };
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <Pressable accessibilityLabel="Close nearby birders" style={styles.backdropPress} onPress={onClose} />
      <View style={styles.card}>
        <View style={styles.header}>
          <View><Text style={styles.title}>Birders & friends</Text><Text style={styles.subtitle}>Approximate areas only · rounded before sharing</Text></View>
          <Pressable accessibilityLabel="Close nearby birders" style={styles.close} onPress={onClose}><Ionicons name="close" size={22} color="#31513d" /></Pressable>
        </View>
        <ScrollView showsVerticalScrollIndicator={false}>
          {account ? <FriendInvitePanel account={account} /> : <View style={styles.signInCard}>
            <Text style={styles.signInTitle}>Save your birder profile</Text>
            <Text style={styles.signInCopy}>Sign in to add friends, invite birders, recover your profile, and earn social rewards.</Text>
            {accountSignInConfigured() ? <View style={styles.authButtons}>
              <Pressable accessibilityRole="button" accessibilityLabel="Continue with Google" style={styles.authButton} disabled={authBusy} onPress={() => void signIn("google")}><Text style={styles.authButtonText}>{authBusy ? "Working…" : "Continue with Google"}</Text></Pressable>
              {Platform.OS !== "web" ? <Pressable accessibilityRole="button" accessibilityLabel="Continue with Apple" style={styles.authButtonSecondary} disabled={authBusy} onPress={() => void signIn("apple")}><Text style={styles.authButtonText}>Continue with Apple</Text></Pressable> : null}
            </View> : <Text style={styles.signInCopy}>Account sign-in is not configured in this build yet.</Text>}
          </View>}
          <Text style={styles.nearbyHeading}>Nearby now</Text>
          {!players.length ? <Text style={styles.emptyCopy}>{account ? "No other birders are sharing nearby right now. Friends and invites are still available above." : "No other birders are sharing nearby right now. Sign in above to add friends and invites."}</Text> : null}
          {players.map((player) => {
            const captures = player.recentCaptures ?? (player.recentCapture ? [player.recentCapture] : []);
            return <View key={player.profile.playerId} style={styles.playerRow}>
              <TrainerAvatar profile={{ name: player.profile.displayName, avatarColor: player.profile.avatarColor, accentColor: player.profile.accentColor, accessory: player.profile.accessory, avatarImage: player.profile.avatarImage }} size={48} />
              <Pressable accessibilityRole="button" accessibilityLabel={`View ${player.profile.displayName} profile`} style={styles.playerCopy} onPress={() => setExpandedPlayerId((current) => current === player.profile.playerId ? undefined : player.profile.playerId)}>
                <View style={styles.nameRow}><Text style={styles.playerName}>{player.profile.displayName}</Text>{player.isFriend ? <Text style={styles.friendBadge}>Friend</Text> : null}</View>
                {player.profile.bio ? <Text style={styles.playerBio} numberOfLines={expandedPlayerId === player.profile.playerId ? undefined : 2}>{player.profile.bio}</Text> : null}
                <Text style={styles.playerMeta}>{minutesAgo(player.presence.lastSeenAt)} · within about {Math.round(player.presence.precisionMeters)}m</Text>
                {captures.length ? <Text style={styles.playerBirds} numberOfLines={expandedPlayerId === player.profile.playerId ? undefined : 2}>Recently saw {captures.slice(0, expandedPlayerId === player.profile.playerId ? 5 : 3).map((capture) => capture.comName).join(" · ")}</Text> : <Text style={styles.playerMeta}>No shared birds yet</Text>}
                {expandedPlayerId === player.profile.playerId ? <View style={styles.profileDetail}>
                  {captures.slice(0, 5).map((capture) => <Text key={`${capture.speciesCode}:${capture.capturedAt}`} style={styles.captureDetail}>{capture.comName} · {captureAge(capture.capturedAt)} · about {Math.round(capture.precisionMeters)}m area</Text>)}
                  <Text style={styles.playerMeta}>Tap again to collapse</Text>
                </View> : null}
              </Pressable>
              {onHidePlayer ? <Pressable accessibilityRole="button" accessibilityLabel={`Hide ${player.profile.displayName}`} hitSlop={8} style={styles.hideButton} onPress={() => onHidePlayer(player)}><Text style={styles.hideText}>Hide</Text></Pressable> : null}
            </View>;
          })}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(6,24,16,.46)", justifyContent: "flex-end" },
  backdropPress: { flex: 1 },
  card: { maxHeight: "72%", backgroundColor: "#f7fbf5", borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 18 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  title: { color: "#173c2b", fontSize: 20, fontWeight: "900" },
  subtitle: { color: "#647569", fontSize: 12, marginTop: 2 },
  close: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  nearbyHeading: { color: "#173c2b", fontSize: 14, fontWeight: "900", marginTop: 12, marginBottom: 2 },
  emptyCopy: { color: "#68796d", fontSize: 12, lineHeight: 17, paddingVertical: 8 },
  signInCard: { borderRadius: 12, padding: 11, backgroundColor: "#ffffff", gap: 7 },
  signInTitle: { color: "#173c2b", fontWeight: "900", fontSize: 13 },
  signInCopy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  authButtons: { gap: 7 },
  authButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#2f7d5b" },
  authButtonSecondary: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#173c2b" },
  authButtonText: { color: "#ffffff", fontWeight: "900", fontSize: 12 },
  playerRow: { flexDirection: "row", gap: 12, paddingVertical: 12, borderTopWidth: 1, borderTopColor: "#dce8de", alignItems: "center" },
  playerCopy: { flex: 1 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  playerName: { color: "#173c2b", fontWeight: "900", fontSize: 15 },
  friendBadge: { color: "#72520c", backgroundColor: "#ffe8a6", borderRadius: 8, overflow: "hidden", paddingHorizontal: 6, paddingVertical: 1, fontSize: 10, fontWeight: "900" },
  playerBio: { color: "#40584a", fontSize: 12, lineHeight: 16, marginTop: 2 },
  playerMeta: { color: "#68796d", fontSize: 12, marginTop: 2 },
  playerBirds: { color: "#2f7d5b", fontWeight: "800", fontSize: 12, marginTop: 5, lineHeight: 17 },
  profileDetail: { marginTop: 7, paddingTop: 7, borderTopWidth: 1, borderTopColor: "#e0eae2", gap: 4 },
  captureDetail: { color: "#40584a", fontSize: 11.5, lineHeight: 16 },
  hideButton: { minHeight: 34, paddingHorizontal: 8, justifyContent: "center" },
  hideText: { color: "#8c4747", fontSize: 12, fontWeight: "800" },
});
