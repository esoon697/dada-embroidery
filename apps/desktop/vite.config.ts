import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { version } from './package.json';

const installer = `release/DaDaStitch-Setup-${version}-x64.exe`;
const installerPath = process.env.AEMB_TEST_RELEASE
  ? path.resolve(process.env.AEMB_TEST_RELEASE, path.basename(installer))
  : path.resolve(__dirname, installer);

export default defineConfig(({ command, mode }) => {
  const webBuild = mode === 'web';
  const browser = command === 'serve' || webBuild;
  const hasInstaller = browser && existsSync(installerPath);
  if (webBuild && command === 'build' && !hasInstaller) {
    throw new Error(`缺少 ${installer}，请先运行 npm run dist 生成 Windows 安装包。`);
  }
  return {
    base: './',
    define: { __BROWSER_HOST__: browser, __DESKTOP_INSTALLER__: hasInstaller ? JSON.stringify('./' + installer) : 'undefined' },
    plugins: [react(), {
      name: 'dadastitch-web',
      transformIndexHtml(html) {
        // The packaged Electron renderer uses IPC and retains the original connect-src.
        return browser ? html.replace("connect-src 'self'", "connect-src 'self' https: http://localhost:*")
          .replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'") : html;
      },
      writeBundle({ dir }) {
        if (!webBuild || !dir) return;
        const target = path.join(dir, installer);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(installerPath, target);
      },
    }],
    resolve: {
      alias: {
        '@aemb/core': path.resolve(__dirname, '../../packages/core/src/index.ts'),
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      fs: {
        allow: [path.resolve(__dirname, '../..')],
      },
    },
    build: {
      outDir: webBuild ? 'dist-web' : 'dist',
      emptyOutDir: true,
      target: 'chrome120',
      sourcemap: false,
      // Keep the framework cache stable when shipping new editor code.
      rollupOptions: {
        output: { manualChunks: { react: ['react', 'react-dom'] } },
      },
    },
  };
});
