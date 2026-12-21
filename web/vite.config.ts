import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Link previews need the full address of their picture.
process.env.VITE_SITE_URL ??= "";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, fs: { allow: [".."] } },
  build: { target: "es2023", manifest: true },
});
