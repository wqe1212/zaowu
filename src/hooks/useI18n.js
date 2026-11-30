import { useMemo } from 'react';
import { getLocale, translate, createTranslator } from '../../shared/i18n.cjs';

export function useI18n(language = 'zh-CN') {
  return useMemo(() => {
    const locale = getLocale(language);
    const t = createTranslator(locale);
    return {
      locale,
      language: locale,
      isEn: locale === 'en-US',
      t,
      translate: (key, params, fallback) => translate(locale, key, params, fallback),
    };
  }, [language]);
}
