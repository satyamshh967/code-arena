import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// While developing, set PUBLIC_URL=http://localhost:5173 for the API, or it refuses this origin.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:4000' } },
});
