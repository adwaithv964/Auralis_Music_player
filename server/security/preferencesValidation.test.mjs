import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  SUPPORTED_MUSIC_LANGUAGES,
  validatePreferencesPatch,
} = require('../security/requestValidation.js');

assert.ok(SUPPORTED_MUSIC_LANGUAGES.includes('malayalam'));
assert.ok(SUPPORTED_MUSIC_LANGUAGES.includes('telugu'));
assert.ok(SUPPORTED_MUSIC_LANGUAGES.includes('kannada'));

// Valid multi-select musicLanguages + musicLanguagesSet + includeAltVersionsInQueue
const valid = validatePreferencesPatch({
  musicLanguages: ['Malayalam', 'Telugu', 'Kannada', 'malayalam'],
  musicLanguagesSet: true,
  includeAltVersionsInQueue: true,
  theme: 'dark',
});
assert.equal(valid.ok, true);
assert.deepEqual(valid.data.musicLanguages, ['malayalam', 'telugu', 'kannada']);
assert.equal(valid.data.musicLanguagesSet, true);
assert.equal(valid.data.includeAltVersionsInQueue, true);
assert.equal(valid.data.theme, 'dark');

// Rejects non-boolean includeAltVersionsInQueue
const badAltFlag = validatePreferencesPatch({ includeAltVersionsInQueue: 'yes' });
assert.equal(badAltFlag.ok, false);

// Rejects empty musicLanguages array
const empty = validatePreferencesPatch({ musicLanguages: [] });
assert.equal(empty.ok, false);

// Rejects unsupported or injected values
const badLang = validatePreferencesPatch({ musicLanguages: ['malayalam', '<script>'] });
assert.equal(badLang.ok, false);

// Rejects non-boolean musicLanguagesSet
const badFlag = validatePreferencesPatch({ musicLanguagesSet: 'yes' });
assert.equal(badFlag.ok, false);

// Rejects prototype-pollution keys
const proto = validatePreferencesPatch(JSON.parse('{"__proto__":{"polluted":true},"theme":"light"}'));
assert.equal(proto.ok, true);
assert.equal(Object.prototype.hasOwnProperty.call(proto.data, '__proto__'), false);

console.log('Preferences validation tests passed (5/5 assertions)');
