/**
 * Loads `.env` of the working folder, for a clone: `bun --preload` runs it before a script. A
 * variable already in the environment wins. Node's parser keeps `$` as written, which Bun's own
 * `.env` loading does not.
 *
 * @module
 */
import { existsSync } from "node:fs"

if (existsSync(".env")) process.loadEnvFile(".env")
