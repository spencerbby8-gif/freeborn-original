/**
 * Mutual-Filter Vault — closed launch registry (approved design v1.2, decision H3).
 *
 * Keys and values are a CLOSED allowlist: no free text ever enters the Vault,
 * which keeps value normalization collision-free and bounds the HMAC input
 * space. "prefer_not_to_say" is stored as its own ordinary value and matches
 * only itself (decision Q2). Unset = no match = nothing revealed: absence of a
 * match-key row can never match.
 */

export const CONSENT_VERSION = "2026-11-v1";

export const VAULT_KEYS = ["vaccination_stance"] as const;
export type VaultKey = (typeof VAULT_KEYS)[number];

export const VAULT_VALUES: Record<VaultKey, readonly string[]> = {
  vaccination_stance: ["vaccinated", "unvaccinated", "prefer_not_to_say"],
};

/** Human-readable labels for the settings editor and the profile card. */
export const VAULT_VALUE_LABELS: Record<string, string> = {
  vaccinated: "Vaccinated",
  unvaccinated: "Unvaccinated",
  prefer_not_to_say: "Prefer not to say",
};

export function isVaultKey(raw: unknown): raw is VaultKey {
  return typeof raw === "string" && (VAULT_KEYS as readonly string[]).includes(raw);
}

/** Trim, lowercase, collapse internal whitespace. Enum membership is checked AFTER normalization. */
export function normalizeVaultValue(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase().replace(/\s+/g, " ") : "";
}

export type VaultEntriesResult =
  | { ok: true; entries: Record<string, string> }
  | { ok: false; error: string };

/**
 * Validates a member-supplied entries object against the closed allowlist.
 * Unknown keys and off-enum values are refused, never coerced. An absent or
 * empty object means "clear every preference" and is valid.
 */
export function validateVaultEntries(input: unknown): VaultEntriesResult {
  if (input === null || input === undefined) return { ok: true, entries: {} };
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Entries must be an object of preference key to answer." };
  }
  const raw = input as Record<string, unknown>;
  const keys = Object.keys(raw);
  if (keys.length > VAULT_KEYS.length) return { ok: false, error: "Unknown private preference key." };
  const entries: Record<string, string> = {};
  for (const key of keys) {
    if (!isVaultKey(key)) return { ok: false, error: "Unknown private preference key." };
    const value = normalizeVaultValue(raw[key]);
    if (!(VAULT_VALUES[key] as readonly string[]).includes(value)) {
      return { ok: false, error: "Choose a supported answer for this preference." };
    }
    entries[key] = value;
  }
  return { ok: true, entries };
}

/* ===========================================================================
   PREFERENCE REGISTRY — SINGLE SOURCE OF TRUTH (Addition 1, design 2026-11-27).
   The ONLY place where a preference key's sensitivity, category, column
   binding, enum and labels live. Feed route, settings route, profile route and
   UI all import from here; no mapping may be hardcoded anywhere else.
   The Vault owns exactly the sensitivity:"vault" keys (VAULT_KEYS above); all
   public keys are plaintext columns on user_profiles and may filter freely.
   Graduating a public key to the vault later is a registry flag flip plus a
   deliberate data migration — no schema rewrite (design §F).
   =========================================================================== */

export type PreferenceCategory = "health" | "family" | "faith" | "lifestyle";
export type Sensitivity = "public" | "vault";

export type PreferenceKeyDef = {
  key: string;
  sensitivity: Sensitivity;
  category: PreferenceCategory;
  /** user_profiles column backing a public key (null for vault keys). */
  column: string | null;
  /** camelCase JSON field name on /api/profile/me (null for vault keys). */
  apiField: string | null;
  /** Display name of the key itself (UI group/legend text). */
  label: string;
  /** Closed enum. No free text ever enters a preference value. */
  values: readonly string[];
  /** Display labels; identity when the stored values are already display strings. */
  labels: Record<string, string>;
  /** true when the column stores a text[] (array stance), false for single text. */
  multi: boolean;
};

import { religionOptions } from "@/lib/onboarding-data";

const IDENTITY_LABELS = (values: readonly string[]): Record<string, string> =>
  Object.fromEntries(values.map((v) => [v, v]));

export const PREFERENCE_REGISTRY: Record<string, PreferenceKeyDef> = {
  diet: {
    label: "Diet",
    key: "diet", sensitivity: "public", category: "health", column: "diet", apiField: "diet", multi: false,
    values: ["omnivore","pescatarian","vegetarian","vegan","halal","kosher","other","prefer_not_to_say"],
    labels: { omnivore:"Omnivore", pescatarian:"Pescatarian", vegetarian:"Vegetarian", vegan:"Vegan", halal:"Halal", kosher:"Kosher", other:"Other", prefer_not_to_say:"Prefer not to say" },
  },
  alcohol: {
    label: "Alcohol",
    key: "alcohol", sensitivity: "public", category: "health", column: "drinking", apiField: "drinking", multi: false,
    values: ["never","rarely","socially","regularly","sober","prefer_not_to_say"],
    labels: { never:"Never", rarely:"Rarely", socially:"Socially", regularly:"Regularly", sober:"Sober", prefer_not_to_say:"Prefer not to say" },
  },
  cannabis: {
    label: "Cannabis",
    key: "cannabis", sensitivity: "public", category: "health", column: "cannabis", apiField: "cannabis", multi: false,
    values: ["never","socially","regularly","prefer_not_to_say"],
    labels: { never:"Never", socially:"Socially", regularly:"Regularly", prefer_not_to_say:"Prefer not to say" },
  },
  fitness: {
    label: "Fitness",
    key: "fitness", sensitivity: "public", category: "health", column: "fitness_level", apiField: "fitnessLevel", multi: false,
    values: ["rarely","moderate","dedicated","athlete","prefer_not_to_say"],
    labels: { rarely:"Rarely", moderate:"Moderate", dedicated:"Dedicated", athlete:"Athlete", prefer_not_to_say:"Prefer not to say" },
  },
  wants_kids: {
    label: "Family plans",
    key: "wants_kids", sensitivity: "public", category: "family", column: "wants_kids", apiField: "wantsKids", multi: false,
    values: ["want_kids","dont_want_kids","open_to_kids","not_sure","prefer_not_to_say"],
    labels: { want_kids:"Want kids", dont_want_kids:"Don't want kids", open_to_kids:"Open to kids", not_sure:"Not sure", prefer_not_to_say:"Prefer not to say" },
  },
  schooling: {
    label: "School preference",
    key: "schooling", sensitivity: "public", category: "family", column: "school_preference", apiField: "schoolPreference", multi: false,
    values: ["homeschool","public_school","private_school","undecided","prefer_not_to_say"],
    labels: { homeschool:"Homeschool", public_school:"Public school", private_school:"Private school", undecided:"Undecided", prefer_not_to_say:"Prefer not to say" },
  },
  religion: {
    label: "Religion",
    key: "religion", sensitivity: "public", category: "faith", column: "religion", apiField: "religion", multi: false,
    values: religionOptions,
    labels: IDENTITY_LABELS(religionOptions),
  },
  practice: {
    label: "Practice",
    key: "practice", sensitivity: "public", category: "faith", column: "practice_level", apiField: "practiceLevel", multi: false,
    values: ["daily","weekly","holidays","rarely","secular","prefer_not_to_say"],
    labels: { daily:"Daily", weekly:"Weekly", holidays:"Holidays", rarely:"Rarely", secular:"Secular", prefer_not_to_say:"Prefer not to say" },
  },
  politics: {
    label: "Politics",
    key: "politics", sensitivity: "public", category: "faith", column: "political_lean", apiField: "politicalLean", multi: false,
    values: ["progressive","liberal","moderate","conservative","libertarian","apolitical","prefer_not_to_say"],
    labels: { progressive:"Progressive", liberal:"Liberal", moderate:"Moderate", conservative:"Conservative", libertarian:"Libertarian", apolitical:"Apolitical", prefer_not_to_say:"Prefer not to say" },
  },
  living_setting: {
    label: "Living setting",
    key: "living_setting", sensitivity: "public", category: "lifestyle", column: "living_setting", apiField: "livingSetting", multi: false,
    values: ["urban","suburban","rural","homestead"],
    labels: { urban:"Urban", suburban:"Suburban", rural:"Rural", homestead:"Homestead" },
  },
  pets: {
    label: "Pets",
    key: "pets", sensitivity: "public", category: "lifestyle", column: "pets", apiField: "pets", multi: true,
    values: ["dog_owner","cat_owner","both","other_pets","no_pets","allergic","prefer_not_to_say"],
    labels: { dog_owner:"Has a dog", cat_owner:"Has a cat", both:"Has dogs and cats", other_pets:"Other pets", no_pets:"No pets", allergic:"Allergic", prefer_not_to_say:"Prefer not to say" },
  },
  relocation: {
    label: "Relocating",
    key: "relocation", sensitivity: "public", category: "lifestyle", column: "relocation_openness", apiField: "relocationOpenness", multi: false,
    values: ["open","considering","not_open","prefer_not_to_say"],
    labels: { open:"Open to relocating", considering:"Considering it", not_open:"Not open", prefer_not_to_say:"Prefer not to say" },
  },
  /* The Vault key, registered alongside the public keys so the boundary is one
     inspectable table. Vault storage/matching never uses `column`. */
  vaccination_stance: {
    label: "Vaccination",
    key: "vaccination_stance", sensitivity: "vault", category: "health", column: null, apiField: null, multi: false,
    values: VAULT_VALUES.vaccination_stance,
    labels: VAULT_VALUE_LABELS,
  },
};

/** Keys a member may filter the feed on (the four-category system). */
export const PUBLIC_FILTER_KEYS = Object.values(PREFERENCE_REGISTRY)
  .filter((d) => d.sensitivity === "public")
  .map((d) => d.key);

export type PublicFilterKey = (typeof PUBLIC_FILTER_KEYS)[number];

/* Onboarding Non-Negotiables Gate — flow-state-in-filter-values.
 *
 * This reserved key is NOT a preference and NOT part of PREFERENCE_REGISTRY:
 * it marks that the member explicitly skipped the onboarding gate ("Skip for
 * now"), so the deck route can tell "chose to browse without non-negotiables"
 * apart from "never saw the gate". It lives inside filter_values because the
 * gate ships with NO migration (DECISIONS.md #5 ruling, 2026-11-29): the
 * filter_values jsonb CHECK constrains only the JSON shape, not the keys.
 * If a dedicated column ever lands, this key MIGRATES to it and stops being
 * written here — consumers must keep treating it as opaque flow state:
 * never scored, never filtered on, never rendered as a preference.
 */
export const ONBOARDING_GATE_SKIP_KEY = "onboarding_gate";
export const ONBOARDING_GATE_SKIP_VALUE = "skipped";
/** DECISIONS.md #5: a member needs this many non-negotiables before the deck
 * opens. The onboarding step enforces it in the UI; the deck route enforces
 * it in the response flag (needsOnboardingGate). Single source for both. */
export const ONBOARDING_GATE_MIN_MUST_MATCH = 3;

export function isPublicFilterKey(raw: unknown): raw is string {
  return typeof raw === "string" && PUBLIC_FILTER_KEYS.includes(raw);
}

/** The closed enum for a registry key, or undefined for unknown keys. */
export function enumFor(key: string): readonly string[] | undefined {
  return PREFERENCE_REGISTRY[key]?.values;
}

/** True when every value is a member of the key's closed enum. */
export function valuesInEnum(key: string, values: unknown): boolean {
  const def = PREFERENCE_REGISTRY[key];
  if (!def || !Array.isArray(values)) return false;
  return values.every((v) => typeof v === "string" && def.values.includes(v));
}

export function categoryFor(key: string): PreferenceCategory | undefined {
  return PREFERENCE_REGISTRY[key]?.category;
}

export function labelsFor(key: string): Record<string, string> | undefined {
  return PREFERENCE_REGISTRY[key]?.labels;
}
