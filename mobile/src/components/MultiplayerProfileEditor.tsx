import { loadMultiplayerAccountSession, type MultiplayerAccountSession } from "../store/accountAuth";
import { createElement, useEffect, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import type { TrainerProfile } from "../types";
import type { MultiplayerSettings } from "../store/multiplayer";
import { createMultiplayerInvite, deleteMultiplayerAccount, fetchMultiplayerBlocks, fetchMultiplayerSocial, fetchMultiplayerStatus, redeemMultiplayerInvite, setMultiplayerBlock, type MultiplayerBlockedPlayer, type MultiplayerSocialState } from "../api";
import * as Clipboard from "expo-clipboard";
import { clearPendingInviteCode, loadMultiplayerSettings, loadPendingInviteCode, multiplayerSecret } from "../store/multiplayer";
import { loadTrainerProfile } from "../store/trainer";
import { accountSignInConfigured, initializeMultiplayerAccount, signInWithProvider, signOutMultiplayerAccount } from "../utils/accountAuth";

interface Props {
  profile: TrainerProfile;
  settings: MultiplayerSettings;
  onProfileChange: (profile: TrainerProfile) => void;
  onSettingsChange: (settings: MultiplayerSettings) => void;
}

async function resizedAvatar(uri: string, width: number, compress: number): Promise<string | undefined> {
  const result = await ImageManipulator.manipulateAsync(uri, [{ resize: { width } }], {
    compress,
    format: ImageManipulator.SaveFormat.JPEG,
    base64: true,
  });
  if (!result.base64) return undefined;
  const dataUrl = `data:image/jpeg;base64,${result.base64}`;
  return dataUrl.length <= 120_000 ? dataUrl : undefined;
}

function pickWebImage(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/jpeg,image/png,image/webp";
    input.style.position = "fixed";
    input.style.opacity = "0";
    input.style.pointerEvents = "none";
    input.style.left = "-1000px";
    document.body.appendChild(input);
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) { resolve(undefined); return; }
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(file);
      input.remove();
    };
    input.click();
  });
}

function inviteLink(code: string): string {
  const base = Platform.OS === "web" && typeof window !== "undefined"
    ? `${window.location.origin}${window.location.pathname}`
    : "https://birdgo.vercel.app/";
  return `${base}?invite=${encodeURIComponent(code)}`;
}

export function MultiplayerProfileEditor({ profile, settings, onProfileChange, onSettingsChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [available, setAvailable] = useState<boolean>();
  const [blockedPlayers, setBlockedPlayers] = useState<MultiplayerBlockedPlayer[]>([]);
  const [account, setAccount] = useState<MultiplayerAccountSession>();
  const [accountBusy, setAccountBusy] = useState(false);
  const [social, setSocial] = useState<MultiplayerSocialState>();
  const [inviteCode, setInviteCode] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void initializeMultiplayerAccount().then(async (session) => { if (!cancelled && session) { setAccount(session); const secret=await multiplayerSecret(); fetchMultiplayerSocial({secret,accessToken:session.accessToken}).then((next)=>{if(!cancelled)setSocial(next)}).catch(()=>undefined); } }).catch(() => undefined);
    void fetchMultiplayerStatus()
      .then(async (status) => {
        if (cancelled) return;
        setAvailable(status.enabled);
        if (!status.enabled) return;
        try {
          const secret = await multiplayerSecret();
          const response = await fetchMultiplayerBlocks({ secret, accessToken: (await loadMultiplayerAccountSession())?.accessToken });
          if (!cancelled) setBlockedPlayers(Array.isArray(response.blocks) ? response.blocks : []);
        } catch {
          if (!cancelled) setBlockedPlayers([]);
        }
      })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const queryCode = new URLSearchParams(window.location.search).get("invite");
    void (async () => {
      const code = queryCode ?? await loadPendingInviteCode();
      if (code && /^[A-Za-z0-9_-]{8,32}$/.test(code)) {
        setInviteCode(code);
      }
    })();
  }, []);

  const preparePhoto = async (sourceUri: string) => {
    const dataUrl = await resizedAvatar(sourceUri, 192, 0.68) ?? await resizedAvatar(sourceUri, 128, 0.5);
    if (!dataUrl) {
      setError("That photo is still too large after resizing. Try a simpler crop.");
      return;
    }
    onProfileChange({ ...profile, avatarImage: dataUrl });
  };

  const choosePhoto = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      let sourceUri: string | undefined;
      if (Platform.OS === "web") {
        sourceUri = await pickWebImage();
      } else {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          setError("Photo access is needed to choose a profile photo.");
          return;
        }
        const selected = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.85,
        });
        sourceUri = selected.canceled ? undefined : selected.assets?.[0]?.uri;
      }
      if (!sourceUri) return;
      await preparePhoto(sourceUri);
    } catch {
      setError("Could not prepare that photo. Try another image.");
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (provider: "google" | "apple") => {
    if (accountBusy) return;
    setAccountBusy(true);
    setError(undefined);
    try {
      const session = await signInWithProvider(provider);
      if (session) {
        setAccount(session);
        onProfileChange(await loadTrainerProfile());
        onSettingsChange(await loadMultiplayerSettings());
      }
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : "Sign-in could not be completed.");
    } finally {
      setAccountBusy(false);
    }
  };

  const deleteAccount = async () => {
    if (!account) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      setError(undefined);
      setNotice(undefined);
      return;
    }
    setAccountBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const secret = await multiplayerSecret();
      await deleteMultiplayerAccount({ secret, accessToken: account.accessToken });
      await signOutMultiplayerAccount();
      setAccount(undefined);
      setSocial(undefined);
      setConfirmingDelete(false);
      setNotice("Multiplayer account deleted. Your local bird collection stays on this device.");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete account right now.");
    } finally {
      setAccountBusy(false);
    }
  };

  const inviteFriend = async () => {
    if (!account) { setError("Sign in before inviting friends."); return; }
    setAccountBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const secret = await multiplayerSecret();
      const result = await createMultiplayerInvite({ secret, accessToken: account.accessToken });
      setSocial((current) => ({ friends: current?.friends ?? [], rewards: current?.rewards ?? [], pendingInvite: result.invite }));
      const copied = await Clipboard.setStringAsync(inviteLink(result.invite.code)).then(() => true).catch(() => false);
      setNotice(copied ? "Single-use invite link copied. Your friend can redeem it after signing in." : "Single-use invite created. Copy the code shown below.");
    } catch (inviteError) { setError(inviteError instanceof Error ? inviteError.message : "Could not create invite."); }
    finally { setAccountBusy(false); }
  };

  const redeemInvite = async () => {
    if (!account || !inviteCode.trim()) return;
    setAccountBusy(true);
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
    } catch (inviteError) { setError(inviteError instanceof Error ? inviteError.message : "Could not redeem invite."); }
    finally { setAccountBusy(false); }
  };

  const signOut = async () => {
    setAccountBusy(true);
    await signOutMultiplayerAccount().catch(() => undefined);
    setAccount(undefined);
    setAccountBusy(false);
  };

  const unblockPlayer = async (player: MultiplayerBlockedPlayer) => {
    try {
      const secret = await multiplayerSecret();
      await setMultiplayerBlock({ secret, accessToken: (await loadMultiplayerAccountSession())?.accessToken }, player.playerId, false);
      setBlockedPlayers((current) => current.filter((entry) => entry.playerId !== player.playerId));
    } catch {
      setError("Could not update blocked players right now.");
    }
  };

  return <View style={styles.container}>
    <Text style={styles.sectionTitle}>Multiplayer profile</Text>
    <Text style={styles.copy}>Nearby players can see this profile, your approximate area, and birds you choose to share. Locations are rounded before leaving BirdGo.</Text>
    <View style={styles.accountCard}>
      <Text style={styles.accountTitle}>Account</Text>
      {account ? <>
        <Text style={styles.accountCopy}>Signed in{account.email ? ` as ${account.email}` : ""}. Your birder profile is saved to this account.</Text>
        {confirmingDelete ? <Text style={styles.deleteWarning}>Tap again to permanently delete your multiplayer account, profile, friends, invites, and shared activity.</Text> : null}
        <View style={styles.accountActions}>
          <Pressable accessibilityRole="button" accessibilityLabel="Sign out of BirdGo account" disabled={accountBusy} onPress={() => void signOut()}><Text style={styles.signOutText}>{accountBusy ? "Working…" : "Sign out"}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={confirmingDelete ? "Confirm permanent multiplayer account deletion" : "Delete multiplayer account"} disabled={accountBusy} onPress={() => void deleteAccount()}><Text style={styles.deleteText}>{confirmingDelete ? "Confirm delete" : "Delete account"}</Text></Pressable>
        </View>
      </> : <>
        <Text style={styles.accountCopy}>Playing as a guest. Sign in to save this profile across devices and keep it if BirdGo is reinstalled.</Text>
        {accountSignInConfigured() ? <View style={styles.authButtons}>
          <Pressable accessibilityRole="button" accessibilityLabel="Continue with Google" style={styles.authButton} disabled={accountBusy} onPress={() => void signIn("google")}><Text style={styles.authButtonText}>{accountBusy ? "Working…" : "Continue with Google"}</Text></Pressable>
          {Platform.OS !== "web" ? <Pressable accessibilityRole="button" accessibilityLabel="Continue with Apple" style={styles.authButtonSecondary} disabled={accountBusy} onPress={() => void signIn("apple")}><Text style={styles.authButtonText}>Continue with Apple</Text></Pressable> : null}
        </View> : <Text style={styles.accountUnavailable}>Account sign-in is not configured in this build yet.</Text>}
      </>}
    </View>
    {account ? <View style={styles.accountCard}>
      <Text style={styles.accountTitle}>Friends & rewards</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Copy friend invite code" disabled={accountBusy} onPress={() => void inviteFriend()}><Text style={styles.unblockText}>{social?.pendingInvite ? `Copy invite ${social.pendingInvite.code}` : "Invite a friend"}</Text></Pressable>
      {social?.pendingInvite ? <Text style={styles.accountCopy}>Single-use code: {social.pendingInvite.code}</Text> : null}
      <TextInput value={inviteCode} onChangeText={setInviteCode} placeholder="Redeem invite code" placeholderTextColor="#789086" style={styles.inviteInput} autoCapitalize="none" />
      {inviteCode.trim() ? <Text style={styles.accountCopy}>{account ? "Invite code ready. Redeem it to add your friend." : "Invite code ready. Sign in, then redeem it to add your friend."}</Text> : null}
      {inviteCode.trim() ? <Pressable accessibilityRole="button" accessibilityLabel="Redeem invite code" disabled={accountBusy} onPress={() => void redeemInvite()}><Text style={styles.unblockText}>Redeem invite</Text></Pressable> : null}
      {social?.friends.length ? <View style={styles.friendList}>{social.friends.slice(0, 5).map((friend) => <View key={friend.playerId} style={styles.friendRow}>
        <Text style={styles.friendName} numberOfLines={1}>{friend.displayName ?? "Birder"}</Text>
        <Text style={styles.friendActivity} numberOfLines={1}>{friend.recentCapture ? `${friend.recentCapture.comName} · ${Math.max(1, Math.round((Date.now() - Date.parse(friend.recentCapture.capturedAt)) / 3600000))}h ago` : "No recent shared birds"}</Text>
      </View>)}</View> : null}
      {social?.rewards.includes("flocking-together") ? <Text style={styles.accountCopy}>Reward earned: Flocking Together</Text> : null}
    </View> : null}
    <View style={styles.photoRow}>
      {Platform.OS === "web" ? createElement("input", {
        type: "file",
        accept: "image/jpeg,image/png,image/webp",
        "aria-label": profile.avatarImage ? "Change profile photo" : "Add profile photo",
        style: { maxWidth: 230, minHeight: 42, color: "#173c2b" },
        onChange: (event: Event) => {
          const file = (event.target as HTMLInputElement).files?.[0];
          if (!file || busy) return;
          setBusy(true);
          setError(undefined);
          const reader = new FileReader();
          reader.onload = () => {
            void (async () => {
              try {
                if (typeof reader.result === "string") await preparePhoto(reader.result);
              } catch {
                setError("Could not prepare that photo. Try another image.");
              } finally {
                setBusy(false);
              }
            })();
          };
          reader.onerror = () => { setError("Could not read that photo."); setBusy(false); };
          reader.readAsDataURL(file);
        },
      }) : <Pressable accessibilityRole="button" style={styles.photoButton} onPress={() => void choosePhoto()}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.photoButtonText}>{profile.avatarImage ? "Change photo" : "Add photo"}</Text>}
      </Pressable>}
      {profile.avatarImage ? <Pressable accessibilityRole="button" style={styles.removeButton} onPress={() => onProfileChange({ ...profile, avatarImage: undefined })}><Text style={styles.removeText}>Remove</Text></Pressable> : null}
    </View>
    <Text style={styles.toggleTitle}>Bio · visible to nearby birders</Text>
    <TextInput
      value={profile.bio ?? ""}
      onChangeText={(bio) => onProfileChange({ ...profile, bio: bio.slice(0, 120) })}
      maxLength={120}
      multiline
      numberOfLines={3}
      placeholder="What birds are you hoping to find?"
      placeholderTextColor="#789086"
      style={styles.bioInput}
    />
    {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {available === false ? <Text style={styles.error}>Multiplayer server is unavailable right now; edits will be kept locally.</Text> : null}
    <View style={styles.toggleRow}>
      <View style={styles.toggleCopy}><Text style={styles.toggleTitle}>Show me nearby</Text><Text style={styles.toggleText}>Share an approximate 250m area while BirdGo is open. Turning this off also hides nearby birders from you.</Text></View>
      <Switch value={settings.sharePresence} onValueChange={(sharePresence) => onSettingsChange({ ...settings, sharePresence })} />
    </View>
    <View style={styles.toggleRow}>
      <View style={styles.toggleCopy}><Text style={styles.toggleTitle}>Share recent birds</Text><Text style={styles.toggleText}>Show your latest captured species with an approximate 1km area.</Text></View>
      <Switch value={settings.shareActivity} onValueChange={(shareActivity) => onSettingsChange({ ...settings, shareActivity })} />
    </View>
    {blockedPlayers.length ? <View style={styles.blockedSection}>
      <Text style={styles.toggleTitle}>Hidden birders</Text>
      {blockedPlayers.map((player) => <View key={player.playerId} style={styles.blockedRow}>
        <Text style={styles.blockedName} numberOfLines={1}>{player.displayName ?? "Birder"}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Show ${player.displayName ?? "birder"} nearby again`} hitSlop={8} onPress={() => void unblockPlayer(player)}><Text style={styles.unblockText}>Show again</Text></Pressable>
      </View>)}
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  container: { marginTop: 16, padding: 12, borderRadius: 14, backgroundColor: "#edf6ef", gap: 9 },
  sectionTitle: { color: "#173c2b", fontWeight: "900", fontSize: 15 },
  copy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  photoRow: { flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" },
  photoButton: { minHeight: 42, borderRadius: 21, paddingHorizontal: 15, alignItems: "center", justifyContent: "center", backgroundColor: "#2f7d5b" },
  photoButtonText: { color: "#fff", fontWeight: "900" },
  removeButton: { minHeight: 42, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  removeText: { color: "#9a3d3d", fontWeight: "800" },
  bioInput: { minHeight: 68, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 9, backgroundColor: "#ffffff", color: "#173c2b", fontSize: 13, textAlignVertical: "top" },
  error: { color: "#9a3d3d", fontSize: 12, fontWeight: "700" },
  notice: { color: "#2f7d5b", fontSize: 12, fontWeight: "800" },
  inviteInput: { minHeight: 42, borderRadius: 10, paddingHorizontal: 11, backgroundColor: "#edf6ef", color: "#173c2b", fontSize: 13 },
  accountCard: { borderRadius: 12, padding: 11, backgroundColor: "#ffffff", gap: 7 },
  accountTitle: { color: "#173c2b", fontWeight: "900", fontSize: 13 },
  accountCopy: { color: "#52665a", fontSize: 12, lineHeight: 17 },
  accountUnavailable: { color: "#7b6b32", fontSize: 12, lineHeight: 16, fontWeight: "700" },
  authButtons: { gap: 7 },
  authButton: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#2f7d5b" },
  authButtonSecondary: { minHeight: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#173c2b" },
  authButtonText: { color: "#fff", fontWeight: "900" },
  accountActions: { flexDirection: "row", gap: 14, alignItems: "center" },
  signOutText: { color: "#52665a", fontWeight: "900" },
  deleteText: { color: "#9a3d3d", fontWeight: "900" },
  deleteWarning: { color: "#9a3d3d", fontSize: 12, lineHeight: 16, fontWeight: "800" },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  toggleCopy: { flex: 1 },
  toggleTitle: { color: "#173c2b", fontWeight: "900", fontSize: 13 },
  toggleText: { color: "#52665a", fontSize: 11, lineHeight: 15, marginTop: 2 },
  blockedSection: { marginTop: 3, paddingTop: 9, borderTopWidth: 1, borderTopColor: "#d4e2d7", gap: 6 },
  blockedRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  blockedName: { flex: 1, color: "#40584a", fontSize: 12, fontWeight: "700" },
  unblockText: { color: "#2f7d5b", fontSize: 12, fontWeight: "900" },
  friendList: { gap: 6 },
  friendRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  friendName: { flex: 1, color: "#173c2b", fontSize: 12, fontWeight: "900" },
  friendActivity: { flex: 1.4, color: "#52665a", fontSize: 11, textAlign: "right" },
});
