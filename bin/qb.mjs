#!/usr/bin/env node
// qb / quantumbet entry: runs the TypeScript CLI through tsx (no build step).
// Siempre desde la carpeta del proyecto (necesita su .env, data/ y los perfiles de navegador), también si se invoca por un enlace.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
register();
await import('../src/cli/qb.ts');
