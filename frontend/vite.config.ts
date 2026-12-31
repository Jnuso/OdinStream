import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      // Let Vite split the entries so the tour never boots the React app.
      input: ['index.html', 'tour.html'],
      output: {
        codeSplitting: {
          // Keep framework and auth dependencies reusable across UI releases.
          groups: [
            { name: 'react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 2 },
            { name: 'supabase', test: /node_modules[\\/]@supabase[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
})
