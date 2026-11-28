import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NearbyPlayer } from "../types";
import { TrainerAvatar } from "./TrainerAvatar";

function minutesAgo(timestamp: string): string {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return "recently";
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 1) return "active now";
  if (minutes < 60) return `active ${minutes}m ago`;
  return `active ${Math.floor(minutes / 60)}h ago`;
}

export function NearbyPlayersModal({ players, onClose, onHidePlayer }: { players: NearbyPlayer[]; onClose: () => void; onHidePlayer?: (player: NearbyPlayer) => void }) {
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <Pressable accessibilityLabel="Close nearby birders" style={styles.backdropPress} onPress={onClose} />
      <View style={styles.card}>
        <View style={styles.header}>
          <View><Text style={styles.title}>Birders nearby</Text><Text style={styles.subtitle}>Approximate areas only · rounded before sharing</Text></View>
          <Pressable accessibilityLabel="Close nearby birders" style={styles.close} onPress={onClose}><Ionicons name="close" size={22} color="#31513d" /></Pressable>
        </View>
        <ScrollView showsVerticalScrollIndicator={false}>
          {players.map((player) => {
            const captures = player.recentCaptures ?? (player.recentCapture ? [player.recentCapture] : []);
            return <View key={player.profile.playerId} style={styles.playerRow}>
              <TrainerAvatar profile={{ name: player.profile.displayName, avatarColor: player.profile.avatarColor, accentColor: player.profile.accentColor, accessory: player.profile.accessory, avatarImage: player.profile.avatarImage }} size={48} />
              <View style={styles.playerCopy}>
                <Text style={styles.playerName}>{player.profile.displayName}</Text>
                {player.profile.bio ? <Text style={styles.playerBio} numberOfLines={2}>{player.profile.bio}</Text> : null}
                <Text style={styles.playerMeta}>{minutesAgo(player.presence.lastSeenAt)} · within about {Math.round(player.presence.precisionMeters)}m</Text>
                {captures.length ? <Text style={styles.playerBirds} numberOfLines={2}>Recently saw {captures.slice(0, 3).map((capture) => capture.comName).join(" · ")}</Text> : <Text style={styles.playerMeta}>No shared birds yet</Text>}
              </View>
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
  playerRow: { flexDirection: "row", gap: 12, paddingVertical: 12, borderTopWidth: 1, borderTopColor: "#dce8de", alignItems: "center" },
  playerCopy: { flex: 1 },
  playerName: { color: "#173c2b", fontWeight: "900", fontSize: 15 },
  playerBio: { color: "#40584a", fontSize: 12, lineHeight: 16, marginTop: 2 },
  playerMeta: { color: "#68796d", fontSize: 12, marginTop: 2 },
  playerBirds: { color: "#2f7d5b", fontWeight: "800", fontSize: 12, marginTop: 5, lineHeight: 17 },
  hideButton: { minHeight: 34, paddingHorizontal: 8, justifyContent: "center" },
  hideText: { color: "#8c4747", fontSize: 12, fontWeight: "800" },
});
