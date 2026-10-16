/**
 * Quién tiene abierto un perfil de Chromium/Brave. `SingletonLock` es un symlink a "<host>-<pid>" que apunta a la nada:
 * `fs.existsSync` lo sigue y da SIEMPRE false (el aviso "perfil abierto" nunca saltaba) — hay que usar readlink.
 */
import fs from 'node:fs';
import path from 'node:path';

/** pid del proceso que tiene el perfil, o undefined si está libre o su dueño ya murió (lock huérfano). */
export function profileHolderPid(dir: string): number | undefined {
  let target: string;
  try {
    target = fs.readlinkSync(path.join(dir, 'SingletonLock'));
  } catch {
    return undefined;
  }
  const pid = Number(target.split('-').pop());
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? pid : undefined;
  }
}
