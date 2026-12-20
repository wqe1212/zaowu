import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: zaowu-media:",
  "media-src 'self' blob: zaowu-media:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' zaowu-design: data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * U204 生产构建内容安全策略插件：仅在 vite build 时向 dist/index.html 注入正式 CSP meta，
 * 开发模式不注入以免影响 Vite HMR 行内脚本。
 */
function injectProductionCspPlugin() {
  return {
    name: 'zaowu-inject-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      if (/http-equiv=["']Content-Security-Policy["']/i.test(html)) {
        return html;
      }
      const metaTag = `    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />\n`;
      return html.replace(/<head>/i, `<head>\n${metaTag}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), injectProductionCspPlugin()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
