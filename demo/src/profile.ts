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
export const socdModes = ['Off', 'Last input', 'Neutral'] as const;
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
    socd: { mode: typeof socdModes[number]; first: string; second: string };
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
    functions: { socd: { mode: 'Off', first: 'key-2-1', second: 'key-2-3' }, dks: {}, macros: {} },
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
