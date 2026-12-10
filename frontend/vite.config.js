import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// `npm run dev:https` serves the app over https on your network, so a phone on the same
// Wi-Fi can use it (phones only allow location, push and installing on secure pages).
// Certificates come from scripts/make-dev-cert.sh. Everything the app talks to (API,
// uploaded files, live updates) goes through this one address and on to Django.
const httpsMode = process.env.DEV_HTTPS === '1'
const certDir = path.resolve(__dirname, 'certs')
const certFile = (name) => path.join(certDir, name)

function devHttps() {
  if (!httpsMode) return undefined
  if (!fs.existsSync(certFile('dev.crt'))) {
    throw new Error('No development certificate yet. Run: npm run https:cert')
  }
  return { key: fs.readFileSync(certFile('dev.key')), cert: fs.readFileSync(certFile('dev.crt')) }
}

// Lets the phone download the dev certificate authority to install it: /dev-ca.crt
const serveDevCa = {
  name: 'serve-dev-ca',
  configureServer(server) {
    server.middlewares.use('/dev-ca.crt', (req, res) => {
      res.setHeader('Content-Type', 'application/x-x509-ca-cert')
      res.setHeader('Content-Disposition', 'attachment; filename="ascent-dev-ca.crt"')
      fs.createReadStream(certFile('dev-ca.crt')).pipe(res)
    })
  },
}

const backend = 'http://127.0.0.1:8000'
// xfwd tells Django the page is https and which address the phone used, so links it
// builds (e.g. delivery photos) point back through this server
const toBackend = { target: backend, changeOrigin: true, secure: false, xfwd: true }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), ...(httpsMode ? [serveDevCa] : [])],
  server: {
    port: 5173,
    host: true,
    https: devHttps(),
    proxy: {
      '/api': toBackend,
      '/media': toBackend,
      '/ws': { ...toBackend, ws: true },
    },
  },
})
