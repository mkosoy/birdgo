import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface MultiplayerAuthUser {
  id: string;
  email?: string;
}

let authClient: SupabaseClient | undefined;

function authClientInstance(): SupabaseClient {
  if (!authClient) {
    authClient = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return authClient;
}

function testAuthUser(token: string): MultiplayerAuthUser | undefined {
  if (!process.env.MULTIPLAYER_LOCAL_FILE || process.env.MULTIPLAYER_AUTH_TEST_MODE !== "true") return undefined;
  const match = /^test:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::([^:]+))?$/i.exec(token);
  return match ? { id: match[1].toLowerCase(), email: match[2] } : undefined;
}

export async function authenticateMultiplayerUser(token: string): Promise<MultiplayerAuthUser | undefined> {
  const localTestUser = testAuthUser(token);
  if (localTestUser) return localTestUser;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return undefined;
  const { data, error } = await authClientInstance().auth.getUser(token);
  if (error || !data.user?.id) return undefined;
  const user = { id: data.user.id, email: typeof data.user.email === "string" ? data.user.email : undefined };
  return user;
}

export async function deleteMultiplayerAuthUser(authUserId: string): Promise<void> {
  if (process.env.MULTIPLAYER_LOCAL_FILE && process.env.MULTIPLAYER_AUTH_TEST_MODE === "true") return;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Account authentication is not configured.");
  const { error } = await authClientInstance().auth.admin.deleteUser(authUserId);
  if (error) throw new Error(error.message ?? "Unable to delete account authentication.");
}
