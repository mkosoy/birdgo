import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import Ionicons from "@expo/vector-icons/Ionicons";
import { createMultiplayerInvite, fetchMultiplayerSocial, redeemMultiplayerInvite, type MultiplayerSocialState } from "../api";
import type { MultiplayerAccountSession } from "../store/accountAuth";
import { clearPendingInviteCode, loadPendingInviteCode, multiplayerSecret } from "../store/multiplayer";
import { TrainerAvatar } from "./TrainerAvatar";

function inviteLink(code: string): string {
  const base = Platform.OS === "web" && typeof window !== "undefined"
    ? `${window.location.origin}${window.location.pathname}`
    : "https://birdgo.vercel.app/";
  return `${base}?invite=${encodeURIComponent(code)}`;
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

export function FriendInvitePanel({ account }: { account: MultiplayerAccountSession }) {
  const [social, setSocial] = useState<MultiplayerSocialState>();
  const [inviteCode, setInviteCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [expandedFriendId, setExpandedFriendId] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const secret = await multiplayerSecret();
      const next = await fetchMultiplayerSocial({ secret, accessToken: account.accessToken }).catch(() => undefined);
      if (!cancelled && next) setSocial(next);
      const queryCode = Platform.OS === "web" && typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("invite") : undefined;
      const pendingCode = queryCode ?? await loadPendingInviteCode().catch(() => undefined);
      if (!cancelled && pendingCode && /^[A-Za-z0-9_-]{8,32}$/.test(pendingCode)) setInviteCode(pendingCode);
    })();
    return () => { cancelled = true; };
  }, [account.accessToken]);

  const inviteFriend = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const secret = await multiplayerSecret();
      const result = await createMultiplayerInvite({ secret, accessToken: account.accessToken });
      setSocial((current) => ({ friends: current?.friends ?? [], rewards: current?.rewards ?? [], pendingInvite: result.invite }));
      const copied = await Clipboard.setStringAsync(inviteLink(result.invite.code)).then(() => true).catch(() => false);
      setNotice(copied ? "Single-use invite link copied. Your friend can redeem it after signing in." : "Single-use invite created. Copy the code shown below.");
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : "Could not create invite.");
    } finally {
      setBusy(false);
    }
  };

  const redeemInvite = async () => {
    if (busy || !inviteCode.trim()) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const secret = await multiplayerSecret();
      await redeemMultiplayerInvite({ secret, accessToken: account.accessToken }, inviteCode.trim());
      setInviteCode("");
      setSocial(await fetchMultiplayerSocial({ secret, accessToken: account.accessToken }));
      if (Platform.OS === "web" && typeof window !== "undefined") window.history.replaceState({}, "", window.location.pathname);
      await clearPendingInviteCode().catch(() => undefined);
      setNotice("Friend added. Rewards unlock after their first capture.");
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : "Could not redeem invite.");
    } finally {
      setBusy(false);
    }
  };

  return <View style={styles.card}>
    <Text style={styles.title}>Friends & rewards</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Copy friend invite link" style={styles.primaryButton} disabled={busy} onPress={() => void inviteFriend()}>
      <Text style={styles.primaryButtonText}>{busy ? "Working…" : social?.pendingInvite ? `Copy invite ${social.pendingInvite.code}` : "Invite a friend"}</Text>
    </Pressable>
    {social?.pendingInvite ? <Text style={styles.copy}>Single-use code: {social.pendingInvite.code}</Text> : null}
    <TextInput value={inviteCode} onChangeText={setInviteCode} placeholder="Redeem invite code" placeholderTextColor="#789086" style={styles.inviteInput} autoCapitalize="none" />
    {inviteCode.trim() ? <Text style={styles.copy}>Invite code ready. Redeem it to add your friend.</Text> : null}
    {inviteCode.trim() ? <Pressable accessibilityRole="button" accessibilityLabel="Redeem invite code" style={styles.secondaryButton} disabled={busy} onPress={() => void redeemInvite()}><Text style={styles.primaryButtonText}>Redeem invite</Text></Pressable> : null}
    {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {social?.friends.length ? <View style={styles.friendList}>{social.friends.slice(0, 5).map((friend) => {
      const captures = friend.recentCaptures ?? (friend.recentCapture ? [friend.recentCapture] : []);
      const expanded = expandedFriendId === friend.playerId;
      return <View key={friend.playerId} style={styles.friendCard}>
        <TrainerAvatar profile={{ name: friend.displayName ?? "Birder", avatarColor: friend.avatarColor ?? "#2f8ee8", accentColor: friend.accentColor ?? "#ffffff", accessory: friend.accessory === "none" || friend.accessory === "cap" || friend.accessory === "visor" || friend.accessory === "hood" ? friend.accessory : "cap", avatarImage: friend.avatarImage }} size={42} />
        <Pressable accessibilityRole="button" accessibilityLabel={`View ${friend.displayName ?? "birder"} profile`} style={styles.friendCopy} onPress={() => setExpandedFriendId((current) => current === friend.playerId ? undefined : friend.playerId)}>
          <View style={styles.friendHeaderRow}><Text style={styles.friendName} numberOfLines={1}>{friend.displayName ?? "Birder"}</Text><Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={14} color="#68796d" /></View>
          {friend.bio ? <Text style={styles.friendBio} numberOfLines={expanded ? undefined : 1}>{friend.bio}</Text> : null}
          <Text style={styles.friendActivity} numberOfLines={expanded ? undefined : 2}>{captures.length ? `Recently saw ${captures.slice(0, expanded ? 3 : 2).map((capture) => capture.comName).join(" · ")}` : "No recent shared birds"}</Text>
          {expanded ? <View style={styles.captureList}>{captures.slice(0, 3).map((capture) => <Text key={`${capture.speciesCode}:${capture.capturedAt}`} style={styles.captureDetail}>{capture.comName} · {captureAge(capture.capturedAt)} · within about {capture.precisionMeters >= 1000 ? `${(capture.precisionMeters / 1000).toFixed(capture.precisionMeters % 1000 ? 1 : 0)}km` : `${Math.round(capture.precisionMeters)}m`}</Text>)}</View> : null}
        </Pressable>
      </View>;
    })}</View> : <View style={styles.emptyFriends}><Ionicons name="people-outline" size={18} color="#2f7d5b" /><Text style={styles.copy}>No friends yet. Invite someone to bird with you.</Text></View>}
    {social?.rewards.includes("flocking-together") ? <View style={styles.rewardPill}><Ionicons name="ribbon" size={14} color="#72520c" /><Text style={styles.rewardText}>Flocking Together earned</Text></View> : null}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, padding: 11, backgroundColor: "#ffffff", gap: 7 },
  title: { color: "#173c2b", fontWeight: "900", fontSize: 13 },
  copy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  primaryButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#2f7d5b", paddingHorizontal: 14 },
  secondaryButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#173c2b", paddingHorizontal: 14 },
  primaryButtonText: { color: "#ffffff", fontSize: 12, fontWeight: "900" },
  inviteInput: { minHeight: 42, borderRadius: 10, paddingHorizontal: 11, backgroundColor: "#edf6ef", color: "#173c2b", fontSize: 13 },
  notice: { color: "#2f7d5b", fontSize: 12, fontWeight: "800" },
  error: { color: "#9a3d3d", fontSize: 12, fontWeight: "700" },
  friendList: { gap: 8 },
  friendCard: { flexDirection: "row", alignItems: "flex-start", gap: 9, borderRadius: 10, padding: 8, backgroundColor: "#f4faf5" },
  friendCopy: { flex: 1 },
  friendHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  friendName: { flex: 1, color: "#173c2b", fontSize: 12, fontWeight: "900" },
  friendBio: { color: "#52665a", fontSize: 11, lineHeight: 15, marginTop: 1 },
  friendActivity: { color: "#2f7d5b", fontSize: 11, lineHeight: 15, fontWeight: "800", marginTop: 3 },
  captureList: { marginTop: 5, paddingTop: 5, borderTopWidth: 1, borderTopColor: "#dbe9df", gap: 3 },
  captureDetail: { color: "#52665a", fontSize: 10.5, lineHeight: 14 },
  emptyFriends: { flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 3 },
  rewardPill: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5, backgroundColor: "#ffe8a6" },
  rewardText: { color: "#72520c", fontSize: 11, fontWeight: "900" },
});
