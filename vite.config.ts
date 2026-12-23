import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { appVersionPlugin } from './scripts/app-version.ts'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), appVersionPlugin(), ...(mode === 'https' ? [basicSsl()] : [])],
}))
