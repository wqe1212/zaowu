'use strict';

/**
 * 造物 ZaoWu UI-DRC（Design Rule Check）静态 AST 门禁配置。
 *
 * 铁律：
 * 1. 全局禁止 JSX 中出现原生 <select>（彻底消灭操作系统原生白底蓝条下拉框）；
 * 2. 禁止在 JSX 内联 style 中写死大数值 zIndex 魔数（统一走 tokens.css 分层变量）。
 */
module.exports = [
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        performance: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        Blob: 'readonly',
        File: 'readonly',
        FileReader: 'readonly',
        FormData: 'readonly',
        Image: 'readonly',
        Audio: 'readonly',
        HTMLElement: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        Event: 'readonly',
        CustomEvent: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        PointerEvent: 'readonly',
        ResizeObserver: 'readonly',
        MutationObserver: 'readonly',
        IntersectionObserver: 'readonly',
        DOMParser: 'readonly',
        AbortController: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        crypto: 'readonly',
        queueMicrotask: 'readonly',
        structuredClone: 'readonly',
        CSS: 'readonly',
        getComputedStyle: 'readonly',
        matchMedia: 'readonly',
        alert: 'readonly',
        confirm: 'readonly',
        prompt: 'readonly',
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      'no-undef': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXOpeningElement[name.name="select"]',
          message:
            '[UI-DRC] 禁止使用原生 <select>，请改用统一无障碍原语 <ZwSelect> 或 <ZwModelPicker>（src/components/ui/）',
        },
        {
          selector: 'JSXOpeningElement[name.name="option"]',
          message:
            '[UI-DRC] 禁止使用原生 <option>，请改用 <ZwSelect options={...}>',
        },
        {
          selector:
            'JSXAttribute[name.name="style"] Property[key.name="zIndex"][value.type="Literal"][value.value>=50]',
          message:
            '[UI-DRC] 禁止在内联 style 中写死 zIndex >= 50 的魔数，请使用 tokens.css 中的 --z-* 分层变量',
        },
      ],
    },
  },
];
