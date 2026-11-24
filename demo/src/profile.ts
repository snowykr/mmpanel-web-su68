export const travel = { min: 0.005, max: 4, step: 0.005 } as const;

export function normalizeTravel(mm: number): number | undefined {
  if (!Number.isFinite(mm)) return undefined;
  const clamped = Math.min(travel.max, Math.max(travel.min, mm));
  return Math.round(clamped * 200) / 200;
}
export const layers = ['Base', 'Fn'] as const;
export type Layer = typeof layers[number];
export const lightingModes = ['off', 'solid', 'pulse', 'spectrum'] as const;
export const responseModes = ['Balanced', 'Beast', 'Eye'] as const;
// The SU68's counter-strafe modes as measured: the SOCD is the fixed A/D SNAP
// (last-input priority on A and D); there is no configurable pair or neutral mode.
export const socdModes = ['Off', 'WASD DKS', 'A/D SNAP'] as const;
export const dksPhases = ['Press', 'Bottom', 'Release', 'Rest'] as const;
export type DksPhase = typeof dksPhases[number];
export type Trigger = { actuationMm: number; enabled: boolean; pressMm: number; releaseMm: number };
export type Profile = {
  trigger: Trigger;
  overrides: Partial<Record<string, Trigger>>;
  lighting: { mode: typeof lightingModes[number]; color: string; brightness: number; speed: number };
  response: typeof responseModes[number];
  bindings: Record<Layer, Record<string, string>>;
  functions: {
    socd: { mode: typeof socdModes[number] };
    dks: Partial<Record<string, Partial<Record<DksPhase, string>>>>;
    macros: Record<string, { action: string; delay: number }[]>;
  };
};

export function freshProfile(): Profile {
  return {
    trigger: { actuationMm: 1.5, enabled: true, pressMm: 0.15, releaseMm: 0.15 },
    overrides: {},
    lighting: { mode: 'solid', color: '#829bff', brightness: 45, speed: 50 },
    response: 'Balanced', bindings: { Base: {}, Fn: {} },
    functions: { socd: { mode: 'Off' }, dks: {}, macros: {} },
  };
}

export function getTrigger(profile: Profile, id: string) {
  return profile.overrides[id] ?? profile.trigger;
}

export function setTrigger(profile: Profile, id: string, change: Partial<Trigger>): Profile {
  return { ...profile, overrides: { ...profile.overrides, [id]: { ...getTrigger(profile, id), ...change } } };
}

export const presets = [
  { name: 'Balanced', caption: 'Everyday setup', profile: freshProfile() },
  { name: 'Competitive', caption: 'Quick reset', profile: { ...freshProfile(), response: 'Beast', trigger: { actuationMm: 0.8, enabled: true, pressMm: 0.05, releaseMm: 0.05 } } satisfies Profile },
  { name: 'Typing', caption: 'Deliberate presses', profile: { ...freshProfile(), trigger: { actuationMm: 2, enabled: false, pressMm: 0.15, releaseMm: 0.15 } } },
];

// Host-side import of an exported draft. It never touches the device; the
// caller only replaces in-memory draft state after this check passes.
export function isImportedProfile(value: unknown): value is Profile {
  if (typeof value !== 'object' || value === null) return false;
  const draft = value as Partial<Profile>;
  const numeric = (entry: unknown) => typeof entry === 'number' && Number.isFinite(entry);
  const trigger = draft.trigger as Partial<Trigger> | undefined;
  const lighting = draft.lighting as Partial<Profile['lighting']> | undefined;
  return trigger !== undefined && numeric(trigger.actuationMm) && numeric(trigger.pressMm)
    && numeric(trigger.releaseMm) && typeof trigger.enabled === 'boolean'
    && typeof draft.overrides === 'object' && draft.overrides !== null
    && lighting !== undefined && lightingModes.includes(lighting.mode as typeof lightingModes[number])
    && typeof lighting.color === 'string' && numeric(lighting.brightness) && numeric(lighting.speed)
    && responseModes.includes(draft.response as typeof responseModes[number])
    && typeof draft.bindings === 'object' && draft.bindings !== null
    && typeof draft.bindings.Base === 'object' && typeof draft.bindings.Fn === 'object'
    && typeof draft.functions === 'object' && draft.functions !== null
    && typeof draft.functions.socd === 'object' && typeof draft.functions.dks === 'object'
    && typeof draft.functions.macros === 'object';
}
