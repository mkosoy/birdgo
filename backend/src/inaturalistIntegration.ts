const INATURALIST_WEB_BASE = "https://www.inaturalist.org";
const INATURALIST_API_BASE = "https://api.inaturalist.org/v1";

interface InatTokenResponse {
  access_token?: string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export interface InatObservationInput {
  speciesGuess: string;
  sciName?: string | null;
  observedOn: string;
  latitude: number;
  longitude: number;
  description?: string;
  photoBase64?: string;
}

async function responseJson(response: Response, fallback: string): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const detail = typeof body.error_description === "string" ? body.error_description : typeof body.error === "string" ? body.error : fallback;
    throw new Error(detail);
  }
  return body;
}

export async function exchangeInaturalistCode(input: { clientId: string; redirectUri: string; code: string; codeVerifier: string }): Promise<{ accessToken: string; scope?: string }> {
  const response = await fetch(`${INATURALIST_WEB_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      code: input.code,
      code_verifier: input.codeVerifier,
      grant_type: "authorization_code",
    }),
  });
  const body = await responseJson(response, "iNaturalist authorization failed") as InatTokenResponse;
  if (!body.access_token) throw new Error("iNaturalist did not return an access token");
  return { accessToken: body.access_token, scope: body.scope };
}

async function inatApiToken(accessToken: string): Promise<string> {
  const response = await fetch(`${INATURALIST_WEB_BASE}/users/api_token`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  const body = await responseJson(response, "Could not authorize the iNaturalist API");
  return typeof body.api_token === "string" ? body.api_token : "";
}

function observationId(body: Record<string, unknown>): number | undefined {
  if (typeof body.id === "number") return body.id;
  const results = body.results;
  if (Array.isArray(results) && results[0] && typeof (results[0] as { id?: unknown }).id === "number") return (results[0] as { id: number }).id;
  return undefined;
}

export async function createInaturalistObservation(accessToken: string, input: InatObservationInput): Promise<{ observationId: number; photoUploaded: boolean; url: string }> {
  const apiToken = await inatApiToken(accessToken);
  if (!apiToken) throw new Error("iNaturalist did not return an API token");
  const scientificName = input.sciName?.trim();
  const response = await fetch(`${INATURALIST_API_BASE}/observations`, {
    method: "POST",
    headers: { Authorization: apiToken, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      observation: {
        species_guess: scientificName || input.speciesGuess,
        observed_on_string: input.observedOn,
        description: input.description?.slice(0, 1000),
        latitude: input.latitude,
        longitude: input.longitude,
        positional_accuracy: 100,
        geoprivacy: "obscured",
      },
    }),
  });
  const created = await responseJson(response, "Could not create the iNaturalist observation");
  const id = observationId(created);
  if (!id) throw new Error("iNaturalist did not return an observation ID");
  let photoUploaded = false;
  if (input.photoBase64) {
    const clean = input.photoBase64.replace(/^data:image\/[^;]+;base64,/, "");
    const bytes = Buffer.from(clean, "base64");
    if (bytes.length) {
      const form = new FormData();
      form.append("observation_photo[observation_id]", `${id}`);
      form.append("file", new Blob([bytes], { type: "image/jpeg" }), "birdgo-capture.jpg");
      try {
        const photoResponse = await fetch(`${INATURALIST_API_BASE}/observation_photos`, {
          method: "POST",
          headers: { Authorization: apiToken, Accept: "application/json" },
          body: form,
        });
        photoUploaded = photoResponse.ok;
      } catch {
        photoUploaded = false;
      }
    }
  }
  return { observationId: id, photoUploaded, url: `https://www.inaturalist.org/observations/${id}` };
}
