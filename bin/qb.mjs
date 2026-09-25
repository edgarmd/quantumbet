#!/usr/bin/env node
// qb / quantumbet entry: runs the TypeScript CLI through tsx (no build step).
import { register } from 'tsx/esm/api';
register();
await import('../src/cli/qb.ts');
