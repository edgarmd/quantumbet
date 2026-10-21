import { describe, expect, it } from 'vitest';
import { triageImage } from '../../src/ocr/triage.js';

const ocr = (text: string) => ({ text, engine: 'vision', ms: 1 }) as never;

/** OCR real de capturas de «SISTEMA DE FÚTBOL» (2026-10-21): el boleto ANTES del partido es el pick; el marcado GANADOR, un resultado. */
describe('triaje de capturas de boletos', () => {
  it('boleto por jugar (Chelsea–Bournemouth, «Cerrar apuesta») → pick', () => {
    const t = triageImage(ocr('300,00€ Sencillas\nSeguir\nReutilizar\nCompartir\nselecciones\nO\nMás de 2\n1.50\nTotal de goles\nChelsea\nSáb 10 oct\nBournemouth\n16:00\nImp:\nGanancias\n300,00€\n450,00€\nCerrar apuesta 300,00€'), { captionBetLike: false });
    expect(t.verdict).not.toBe('PROOF');
  });
  it('boleto marcado GANADOR y en vivo (minuto, posesión) → resultado, no gasta modelo', () => {
    const t = triageImage(ocr('GANADOR\n300,00€ Crear apuesta\nCompartir\n1.50\nMás de 2 goles\nTotal de goles\nManchester City\nPSG\nM Akliouche Posesión del balón\n3\n32:57\nGanancias\n450,00€'));
    expect(t.verdict).toBe('PROOF');
  });
});
