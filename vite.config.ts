import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindVite from '@tailwindcss/vite';
// Optional: consider using unplugin-icons to compile icons at build time
// import Icons from 'unplugin-icons/vite';
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  root: "./client",
  plugins: [react(), tailwindVite() /*, Icons({ compiler: 'jsx', jsx: 'react' }) */],

  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./client/src"),
      "@shared": path.resolve(__dirname, "./shared"),
      "@assets": path.resolve(__dirname, "./attached_assets"),
    },
  },

  build: {
    outDir: "../dist/public",
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2000,

    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "client/index.html"),
      },
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            // ─── Framework core (highest priority so library chunks never pull React/ReactDOM in) ───
            {
              name: 'react-core',
              test: /[\\/]node_modules[\\/](react|react-dom|react-is|react-router|react-router-dom|scheduler)[\\/]/,
              priority: 30,
            },

            // ─── Web3 (split lazy account/chain subpaths before core viem) ───
            {
              name: 'web3-accounts',
              test: /[\\/]node_modules[\\/](viem[\\/]_esm[\\/]accounts|@scure[\\/](bip39|bip32)|scrypt-js)[\\/]/,
              priority: 25,
            },
            {
              name: 'web3-chains',
              test: /[\\/]node_modules[\\/]viem[\\/]_esm[\\/]chains[\\/]/,
              priority: 25,
            },
            {
              name: 'web3-react',
              test: /[\\/]node_modules[\\/](wagmi|@wagmi)[\\/]/,
              priority: 15,
            },
            {
              name: 'web3-core',
              test: /[\\/]node_modules[\\/]viem[\\/]/,
              priority: 10,
            },

            // ─── UI — Radix split by component ───
            {
              name: 'ui-dialog',
              test: /[\\/]node_modules[\\/]@radix-ui[\\/]react-(dialog|alert-dialog)[\\/]/,
              priority: 20,
            },
            {
              name: 'ui-select',
              test: /[\\/]node_modules[\\/]@radix-ui[\\/](react-select|react-dropdown-menu)[\\/]/,
              priority: 20,
            },
            {
              name: 'ui-radix',
              test: /[\\/]node_modules[\\/]@radix-ui[\\/]/,
              priority: 15,
            },

            // ─── Utils ───
            {
              name: 'realtime',
              test: /[\\/]node_modules[\\/](socket\.io-client|engine\.io-client)[\\/]/,
              priority: 15,
            },
            {
              name: 'query-client',
              test: /[\\/]node_modules[\\/]@tanstack[\\/](react-query|query-core)[\\/]/,
              priority: 15,
            },
            {
              name: 'date-utils',
              test: /[\\/]node_modules[\\/]date-fns[\\/]/,
              priority: 15,
            },
            {
              name: 'lodash',
              test: /[\\/]node_modules[\\/]lodash/,
              priority: 15,
            },

            // ─── Charts — split by library (lowest priority; share react-core rather than capturing it) ───
            {
              name: 'charts-recharts',
              test: /[\\/]node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|react-smooth)[\\/]/,
              priority: 5,
            },
            {
              name: 'charts-chartjs',
              test: /[\\/]node_modules[\\/](chart\.js|react-chartjs[^\\/]*)[\\/]/,
              priority: 5,
            },
          ],
        },
      },
    },
  },

  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
    allowedHosts: true,
    hmr: true,
    proxy: {
      "/api": {
        target: "http://localhost:5000",
        changeOrigin: true,
        secure: false,
      },
      "/ws": {
        target: "http://localhost:5000",
        ws: true,
        changeOrigin: true,
        secure: false,
      },
    },
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**', '**/dist/**'],
    },
  },

  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-router-dom',
      '@tanstack/react-query',
    ],
    // REMOVED: force: true
    // REMOVED: recharts, viem, wagmi (let Vite discover these naturally)
  },
});