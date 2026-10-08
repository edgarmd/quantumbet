#!/usr/bin/env node
// bet: menú para armar una apuesta a mano (sencilla o parlay) en Playdoit, Ivibet y Betway. Equivale a `qb apostar`.
// Funciona desde cualquier carpeta: el proyecto necesita su .env, data/ y los perfiles de navegador (.profile-*).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
register();
process.argv.splice(2, 0, 'apostar');
await import('../src/cli/qb.ts');
