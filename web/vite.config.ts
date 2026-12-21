import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, fs: { allow: [".."] } },
  build: { target: "es2023", manifest: true },
});
