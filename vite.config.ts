import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { handleApiRequest } from './mediaProxy';

function streamProxyPlugin() {
  return {
    name: 'google-drive-stream-proxy',
    configureServer(server: any) {
      server.middlewares.use(handleApiRequest);
    },
    configurePreviewServer(server: any) {
      server.middlewares.use(handleApiRequest);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  Object.assign(process.env, env);
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      watch: {
        ignored: ['**/.cache/**', '**/dist/**', '**/.git/**'],
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      streamProxyPlugin(),
      {
        name: 'ignore-missing-sourcemaps',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url && req.url.endsWith('.map')) {
              res.statusCode = 404;
              res.end();
              return;
            }
            next();
          });
        },
      },
    ],
    envPrefix: ['VITE_', 'GOOGLE_'],
    define: {
      'process.env.GOOGLE_API_KEY': JSON.stringify(env.GOOGLE_API_KEY || ''),
      'process.env.GOOGLE_CLIENT_ID': JSON.stringify(env.GOOGLE_CLIENT_ID || ''),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
  };
});
