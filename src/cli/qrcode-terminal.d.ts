// qrcode-terminal no trae tipos: solo lo que usa `qb 2fa setup`
declare module 'qrcode-terminal' {
  const qrcode: { generate(text: string, opts: { small?: boolean }, cb: (qr: string) => void): void };
  export default qrcode;
}
