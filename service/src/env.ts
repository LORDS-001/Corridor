// Imported first. Keeps the service's records apart from the scripts', so that
// it never pays out a request that a script is working on.
import { fileURLToPath } from "node:url";

process.env.CORRIDOR_STORE ??= fileURLToPath(new URL("../../.corridor/service", import.meta.url));
