export interface BirdIdentification {
  isBird: boolean;
  commonName: string | null;
  sciName: string | null;
  confidence: number;
  reasoning?: string;
  alternatives?: Array<{ commonName: string; sciName?: string | null; confidence?: number }>;
}

export interface BirdComparison {
  assessment: "current" | "proposed" | "uncertain";
  confidence: number;
  explanation: string;
  keyDifferences: string[];
  provider: BirdIdProvider;
}

export type BirdIdProvider = "heuristic" | "huggingface" | "gemini" | "openai";

export interface BirdIdKeys {
  huggingface?: string;
  gemini?: string;
  openai?: string;
  huggingfaceModel?: string;
  geminiModel?: string;
}

interface OpenAiResponse {
  choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
}

interface HuggingFacePrediction {
  label?: unknown;
  score?: unknown;
}

function identificationPrompt(hints: string[]): string {
  const hintText = hints.length
    ? ` Nearby species hypotheses include: ${hints.slice(0, 5).join(", ")}. Use them only as weak priors; identify what is actually visible.`
    : "";
  return `Is this a bird? If yes, return the most likely species common name and scientific name. If visibility is poor, still provide the best evidence-based bird hypothesis rather than returning null, but lower confidence honestly.${hintText} Respond as strict JSON {"isBird":boolean,"commonName":string|null,"sciName":string|null,"confidence":number,"reasoning":string,"alternatives":[{"commonName":string,"sciName":string|null,"confidence":number}]}. Keep reasoning concise and visual; alternatives should contain at most 2 plausible species.`;
}

function heuristicIdentify(): BirdIdentification {
  return {
    isBird: false,
    commonName: null,
    sciName: null,
    confidence: 0,
  };
}

function parseIdentification(content: string): BirdIdentification {
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("Bird identification provider returned no JSON object");
  const parsed = JSON.parse(jsonMatch[0]) as Partial<BirdIdentification>;
  return {
    isBird: Boolean(parsed.isBird),
    commonName: typeof parsed.commonName === "string" ? parsed.commonName : null,
    sciName: typeof parsed.sciName === "string" ? parsed.sciName : null,
    confidence:
      typeof parsed.confidence === "number"
        ? Math.max(0, Math.min(1, parsed.confidence))
        : 0,
    reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning.slice(0, 600) : undefined,
    alternatives: Array.isArray(parsed.alternatives)
      ? parsed.alternatives.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const candidate = entry as { commonName?: unknown; sciName?: unknown; confidence?: unknown };
        return typeof candidate.commonName === "string" && candidate.commonName.trim()
          ? [{ commonName: candidate.commonName.trim().slice(0, 100), sciName: typeof candidate.sciName === "string" ? candidate.sciName.trim().slice(0, 140) : null, confidence: typeof candidate.confidence === "number" ? Math.max(0, Math.min(1, candidate.confidence)) : undefined }]
          : [];
      }).slice(0, 2)
      : undefined,
  };
}

function imageBytes(imageBase64: string): Uint8Array {
  const encoded = imageBase64.replace(/^data:image\/[^;]+;base64,/, "");
  return Buffer.from(encoded, "base64");
}

async function openAiIdentify(imageBase64: string, apiKey: string, hints: string[]): Promise<BirdIdentification> {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      response_format: { type: "json_object" },
      messages: [{
        role: "user",
        content: [
          { type: "text", text: identificationPrompt(hints) },
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64.replace(/^data:image\/[^;]+;base64,/, "")}` } },
        ],
      }],
    }),
  });
  if (!response.ok) throw new Error(`OpenAI request failed with status ${response.status}`);
  const body = (await response.json()) as OpenAiResponse;
  const content = body.choices?.[0]?.message?.content;
  const text = typeof content === "string"
    ? content
    : Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : "";
  return parseIdentification(text);
}

async function geminiIdentifyWithModel(
  imageBase64: string,
  apiKey: string,
  hints: string[],
  model: string,
): Promise<BirdIdentification> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: identificationPrompt(hints) },
            { inline_data: { mime_type: "image/jpeg", data: imageBase64.replace(/^data:image\/[^;]+;base64,/, "") } },
          ],
        }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
  );
  if (!response.ok) throw new Error(`Gemini ${model} request failed with status ${response.status}`);
  const body = (await response.json()) as GeminiResponse;
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
  return parseIdentification(text);
}

async function geminiIdentify(
  imageBase64: string,
  apiKey: string,
  hints: string[],
  preferredModel?: string,
): Promise<BirdIdentification> {
  const models = [...new Set([
    preferredModel,
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
  ].filter((model): model is string => Boolean(model)))];
  let lastError: unknown;
  for (const model of models) {
    try {
      return await geminiIdentifyWithModel(imageBase64, apiKey, hints, model);
    } catch (error) {
      lastError = error;
      console.warn(`Gemini ${model} bird identification unavailable`, error);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Gemini bird identification failed");
}

async function huggingFaceIdentify(
  imageBase64: string,
  apiKey: string,
  model: string,
): Promise<BirdIdentification> {
  const url = `https://api-inference.huggingface.co/models/${model}`;
  const request = () => fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/octet-stream",
    },
    body: imageBytes(imageBase64) as BodyInit,
  });
  let response = await request();
  if (response.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    response = await request();
  }
  if (!response.ok) throw new Error(`Hugging Face request failed with status ${response.status}`);
  const predictions = (await response.json()) as HuggingFacePrediction[];
  const top = predictions[0];
  if (!top || typeof top.label !== "string" || typeof top.score !== "number") {
    throw new Error("Hugging Face returned no prediction");
  }
  return {
    isBird: true,
    commonName: top.label,
    sciName: null,
    confidence: Math.max(0, Math.min(1, top.score)),
  };
}

async function identifyWithProvider(
  imageBase64: string,
  hints: string[],
  provider: BirdIdProvider,
  keys: BirdIdKeys,
): Promise<BirdIdentification & { provider: BirdIdProvider }> {
  if (provider === "heuristic") return { ...heuristicIdentify(), provider: "heuristic" };
  if (provider === "huggingface" && keys.huggingface) {
    return {
      ...(await huggingFaceIdentify(
        imageBase64,
        keys.huggingface,
        keys.huggingfaceModel ?? "dennisjooo/Birds-Classifier-EfficientNetB2",
      )),
      provider: "huggingface",
    };
  }
  if (provider === "gemini" && keys.gemini) {
    return { ...(await geminiIdentify(imageBase64, keys.gemini, hints, keys.geminiModel)), provider: "gemini" };
  }
  if (provider === "openai" && keys.openai) {
    return { ...(await openAiIdentify(imageBase64, keys.openai, hints)), provider: "openai" };
  }
  throw new Error(`${provider} bird identification is not configured`);
}

export async function identifyBird(
  imageBase64: string,
  hints: string[],
  provider: BirdIdProvider,
  keys: BirdIdKeys,
): Promise<BirdIdentification & { provider: BirdIdProvider }> {
  if (provider === "heuristic") return { ...heuristicIdentify(), provider: "heuristic" };
  const candidates = [...new Set<BirdIdProvider>([provider, "gemini", "openai", "huggingface"])]
    .filter((candidate) => candidate === provider || (candidate === "gemini" && keys.gemini) || (candidate === "openai" && keys.openai) || (candidate === "huggingface" && keys.huggingface));
  let negativeResult: (BirdIdentification & { provider: BirdIdProvider }) | undefined;
  for (const candidate of candidates) {
    try {
      const result = await identifyWithProvider(imageBase64, hints, candidate, keys);
      if (result.isBird || result.commonName || result.sciName) return result;
      negativeResult ??= result;
    } catch (error) {
      console.error(`${candidate} bird identification failed`, error);
    }
  }
  return negativeResult ?? { ...heuristicIdentify(), provider: "heuristic" };
}

function comparisonPrompt(currentName: string, proposedName: string, hints: string[]): string {
  const hintText = hints.length ? ` Nearby species context includes: ${hints.slice(0, 5).join(", ")}.` : "";
  return `Compare the visible bird in this image against two identification hypotheses: current "${currentName}" and proposed "${proposedName}".${hintText} Judge only visible evidence; do not simply agree with either label. If the evidence is insufficient, choose uncertain. Respond as strict JSON {"assessment":"current"|"proposed"|"uncertain","confidence":number,"explanation":string,"keyDifferences":["feature comparison"]}. Explanation must clearly say why one species fits better than the other, or what evidence is missing.`;
}

function parseComparison(content: string, provider: BirdIdProvider): BirdComparison {
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("Bird comparison provider returned no JSON object");
  const parsed = JSON.parse(jsonMatch[0]) as { assessment?: unknown; confidence?: unknown; explanation?: unknown; keyDifferences?: unknown };
  const assessment = parsed.assessment === "current" || parsed.assessment === "proposed" ? parsed.assessment : "uncertain";
  return {
    assessment,
    confidence: typeof parsed.confidence === "number" ? Math.max(0, Math.min(1, parsed.confidence)) : 0,
    explanation: typeof parsed.explanation === "string" && parsed.explanation.trim() ? parsed.explanation.trim().slice(0, 1000) : "The visible evidence is insufficient for a confident comparison.",
    keyDifferences: Array.isArray(parsed.keyDifferences) ? parsed.keyDifferences.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim().slice(0, 220)).filter(Boolean).slice(0, 5) : [],
    provider,
  };
}

async function geminiCompare(imageBase64: string, apiKey: string, currentName: string, proposedName: string, hints: string[], model: string): Promise<BirdComparison> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: comparisonPrompt(currentName, proposedName, hints) },
            { inline_data: { mime_type: "image/jpeg", data: imageBase64.replace(/^data:image\/[^;]+;base64,/, "") } },
          ],
        }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
  );
  if (!response.ok) throw new Error(`Gemini ${model} comparison failed with status ${response.status}`);
  const body = (await response.json()) as GeminiResponse;
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
  return parseComparison(text, "gemini");
}

async function openAiCompare(imageBase64: string, apiKey: string, currentName: string, proposedName: string, hints: string[]): Promise<BirdComparison> {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      response_format: { type: "json_object" },
      messages: [{
        role: "user",
        content: [
          { type: "text", text: comparisonPrompt(currentName, proposedName, hints) },
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64.replace(/^data:image\/[^;]+;base64,/, "")}` } },
        ],
      }],
    }),
  });
  if (!response.ok) throw new Error(`OpenAI comparison failed with status ${response.status}`);
  const body = (await response.json()) as OpenAiResponse;
  const content = body.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : "";
  return parseComparison(text, "openai");
}

export async function compareBirdIdentification(
  imageBase64: string,
  currentName: string,
  proposedName: string,
  hints: string[],
  keys: BirdIdKeys,
  preferredModel?: string,
): Promise<BirdComparison> {
  const models = [...new Set([preferredModel, "gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-2.5-flash"].filter((model): model is string => Boolean(model)))];
  if (keys.gemini) {
    let lastError: unknown;
    for (const model of models) {
      try {
        return await geminiCompare(imageBase64, keys.gemini, currentName, proposedName, hints, model);
      } catch (error) {
        lastError = error;
        console.warn(`Gemini ${model} bird comparison unavailable`, error);
      }
    }
    if (!keys.openai) throw lastError instanceof Error ? lastError : new Error("Gemini bird comparison failed");
  }
  if (keys.openai) return openAiCompare(imageBase64, keys.openai, currentName, proposedName, hints);
  throw new Error("No comparison-capable bird identification provider is configured");
}
