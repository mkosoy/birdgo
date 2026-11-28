import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { createMultiplayerInvite, fetchMultiplayerSocial, redeemMultiplayerInvite, type MultiplayerSocialState } from "../api";
import type { MultiplayerAccountSession } from "../store/accountAuth";
import { clearPendingInviteCode, loadPendingInviteCode, multiplayerSecret } from "../store/multiplayer";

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
    <Pressable accessibilityRole="button" accessibilityLabel="Copy friend invite link" disabled={busy} onPress={() => void inviteFriend()}>
      <Text style={styles.actionText}>{busy ? "Working…" : social?.pendingInvite ? `Copy invite ${social.pendingInvite.code}` : "Invite a friend"}</Text>
    </Pressable>
    {social?.pendingInvite ? <Text style={styles.copy}>Single-use code: {social.pendingInvite.code}</Text> : null}
    <TextInput value={inviteCode} onChangeText={setInviteCode} placeholder="Redeem invite code" placeholderTextColor="#789086" style={styles.inviteInput} autoCapitalize="none" />
    {inviteCode.trim() ? <Text style={styles.copy}>Invite code ready. Redeem it to add your friend.</Text> : null}
    {inviteCode.trim() ? <Pressable accessibilityRole="button" accessibilityLabel="Redeem invite code" disabled={busy} onPress={() => void redeemInvite()}><Text style={styles.actionText}>Redeem invite</Text></Pressable> : null}
    {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {social?.friends.length ? <View style={styles.friendList}>{social.friends.slice(0, 5).map((friend) => <View key={friend.playerId} style={styles.friendRow}>
      <Text style={styles.friendName} numberOfLines={1}>{friend.displayName ?? "Birder"}</Text>
      <Text style={styles.friendActivity} numberOfLines={1}>{friend.recentCapture ? `${friend.recentCapture.comName} · ${captureAge(friend.recentCapture.capturedAt)}` : "No recent shared birds"}</Text>
    </View>)}</View> : <Text style={styles.copy}>No friends yet. Invite someone to bird with you.</Text>}
    {social?.rewards.includes("flocking-together") ? <Text style={styles.copy}>Reward earned: Flocking Together</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, padding: 11, backgroundColor: "#ffffff", gap: 7 },
  title: { color: "#173c2b", fontWeight: "900", fontSize: 13 },
  copy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  actionText: { color: "#2f7d5b", fontSize: 12, fontWeight: "900" },
  inviteInput: { minHeight: 42, borderRadius: 10, paddingHorizontal: 11, backgroundColor: "#edf6ef", color: "#173c2b", fontSize: 13 },
  notice: { color: "#2f7d5b", fontSize: 12, fontWeight: "800" },
  error: { color: "#9a3d3d", fontSize: 12, fontWeight: "700" },
  friendList: { gap: 6 },
  friendRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  friendName: { flex: 1, color: "#173c2b", fontSize: 12, fontWeight: "900" },
  friendActivity: { flex: 1.4, color: "#52665a", fontSize: 11, textAlign: "right" },
});
