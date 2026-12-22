export interface MusicLanguageOption {
  id: string;
  label: string;
}

export const MUSIC_LANGUAGES: readonly MusicLanguageOption[] = [
  { id: 'malayalam', label: 'Malayalam' },
  { id: 'tamil', label: 'Tamil' },
  { id: 'hindi', label: 'Hindi' },
  { id: 'english', label: 'English' },
  { id: 'telugu', label: 'Telugu' },
  { id: 'kannada', label: 'Kannada' },
  { id: 'punjabi', label: 'Punjabi' },
  { id: 'bengali', label: 'Bengali' },
  { id: 'marathi', label: 'Marathi' },
] as const;

const VALID_LANG_IDS = new Set(MUSIC_LANGUAGES.map((l) => l.id));
const LABEL_BY_ID = new Map(MUSIC_LANGUAGES.map((l) => [l.id, l.label]));

export function normalizeMusicLanguages(
  raw: unknown,
  fallbackSingle?: string,
): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];

  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (clean === 'all') {
      return ['all'];
    }
    if (!clean || !VALID_LANG_IDS.has(clean)) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }

  if (out.length > 0) return out;

  if (fallbackSingle) {
    const fb = fallbackSingle.trim().toLowerCase();
    if (fb === 'all') return ['all'];
    if (VALID_LANG_IDS.has(fb)) return [fb];
  }
  return ['malayalam'];
}

export function formatMusicLanguagesParam(langs: readonly string[] | string): string {
  const list = normalizeMusicLanguages(langs);
  if (list.length === 1) return list[0]!;
  return [...list].sort().join(',');
}

export function formatMusicLanguageLabel(id: string): string {
  const clean = id.trim().toLowerCase();
  if (clean === 'all') return 'All';
  return LABEL_BY_ID.get(clean) ?? (clean ? clean[0]!.toUpperCase() + clean.slice(1) : 'Malayalam');
}

export function formatMusicLanguagesHeading(langs: readonly string[]): string {
  const list = normalizeMusicLanguages(langs);
  if (list.length === 1 && list[0] === 'all') {
    return 'Listen Across Languages';
  }
  if (list.length === 1) {
    return `${formatMusicLanguageLabel(list[0]!)} Music`;
  }
  if (list.length <= 3) {
    return `${list.map(formatMusicLanguageLabel).join(' · ')} Music`;
  }
  return `Your ${list.length} Music Languages`;
}
