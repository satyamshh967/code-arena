const MAX_CODE_LENGTH = 50000;

const LANGUAGE_ALIASES = {
  js: 'javascript',
  javascript: 'javascript',
  py: 'python',
  python: 'python',
  java: 'java'
};

/**
 * Normalize a user-supplied language identifier to its canonical name.
 * Returns null for unsupported languages.
 */
export const normalizeLanguage = (language) => {
  if (typeof language !== 'string') return null;
  return LANGUAGE_ALIASES[language.trim().toLowerCase()] || null;
};

export const SUPPORTED_LANGUAGES = Object.keys(LANGUAGE_ALIASES);

/**
 * Input checks only. What the code does is never inspected: the container is
 * the isolation boundary, and pattern matching rejects valid programs.
 */
export const validateCode = (code, language) => {
  if (typeof code !== 'string') {
    return { valid: false, reason: 'Code must be a string.' };
  }

  if (code.length > MAX_CODE_LENGTH) {
    return { valid: false, reason: 'Code exceeds maximum allowed length.' };
  }

  if (!normalizeLanguage(language)) {
    return { valid: false, reason: `Unsupported language: ${language}` };
  }

  return { valid: true };
};
