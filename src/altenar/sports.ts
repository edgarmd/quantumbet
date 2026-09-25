import { SPORT_IDS } from './enums.js';
import type { SportKey } from '../model/market.js';

/** Playdoit sportId → sport key. */
export const SPORT_BY_ID: Record<number, SportKey> = Object.fromEntries(Object.entries(SPORT_IDS).map(([k, v]) => [v, k as SportKey]));
