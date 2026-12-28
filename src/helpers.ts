// Copyright (C) 2024 Todd Kulesza <todd@dropline.net>

// This file is part of TopHat.

// TopHat is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

// TopHat is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
// GNU General Public License for more details.

// You should have received a copy of the GNU General Public License
// along with TopHat. If not, see <https://www.gnu.org/licenses/>.

import Gio from 'gi://Gio';

const decoder = new TextDecoder('utf-8');

export enum DisplayType {
  Chart,
  Numeric,
  Both,
}

const ONE_MB_IN_B = 1000000;
const TEN_MB_IN_B = 10000000;
export const ONE_GB_IN_B = 1000000000;
const TEN_GB_IN_B = 10000000000;
const ONE_TB_IN_B = 1000000000000;
const TEN_TB_IN_B = 10000000000000;

const RE_SYSCTL_LINE = /^([^:\s]+):\s*(.*)$/;
const RE_IGNORED_NET_IFACE = /^(lo|bridge|pflog|pfsync)\d*$/;

export function GBytesToHumanString(gb: number): string {
  return bytesToHumanString(gb * ONE_GB_IN_B);
}

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

export function execCommand(argv: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    try {
      const proc = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
      );
      proc
        .communicate_utf8_async(null, null)
        .then(([stdout]) => {
          if (stdout) {
            resolve((stdout as unknown as string).trim());
          } else {
            resolve('');
          }
        })
        .catch((e: unknown) => {
          reject(`Could not run ${argv.join(' ')}: ${e}`);
        });
    } catch (e: unknown) {
      reject(`Could not run ${argv.join(' ')}: ${e}`);
    }
  });
}

export function execCommandSync(argv: string[], reportErrs = true): string {
  try {
    const proc = Gio.Subprocess.new(
      argv,
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
    );
    const [, stdoutBytes] = proc.communicate(null, null);
    if (!stdoutBytes) {
      return '';
    }
    const bytes = stdoutBytes.get_data();
    if (!bytes) {
      return '';
    }
    return decoder.decode(bytes).trim();
  } catch (e: unknown) {
    if (reportErrs) {
      console.error(`[TopHat] Could not run ${argv.join(' ')}: ${e}`);
    }
    return '';
  }
}

export function parseSysctlOutput(output: string): Map<string, string> {
  const result = new Map<string, string>();
  if (!output) {
    return result;
  }
  const lines = output.split('\n');
  for (const line of lines) {
    const m = line.match(RE_SYSCTL_LINE);
    if (m) {
      result.set(m[1], m[2].trim());
    }
  }
  return result;
}

export async function sysctlRead(keys: string[]): Promise<Map<string, string>> {
  if (keys.length === 0) {
    return new Map<string, string>();
  }
  const output = await execCommand(['sysctl', '-i', ...keys]);
  return parseSysctlOutput(output);
}

export function sysctlReadSync(
  keys: string[],
  reportErrs = false
): Map<string, string> {
  if (keys.length === 0) {
    return new Map<string, string>();
  }
  const output = execCommandSync(['sysctl', '-i', ...keys], reportErrs);
  return parseSysctlOutput(output);
}

export interface NetInterfaceStats {
  name: string;
  bytesRecv: number;
  bytesSent: number;
}

export function isIgnoredNetInterface(name: string): boolean {
  return RE_IGNORED_NET_IFACE.test(name);
}

export function parseNetstatJson(output: string): NetInterfaceStats[] {
  const interfaces = new Array<NetInterfaceStats>();
  if (!output) {
    return interfaces;
  }
  const parsed = JSON.parse(output) as {
    statistics?: {
      interface?: Array<{
        name?: string;
        network?: string;
        'received-bytes'?: number;
        'sent-bytes'?: number;
      }>;
    };
  };
  const entries = parsed?.statistics?.interface;
  if (!Array.isArray(entries)) {
    return interfaces;
  }
  for (const entry of entries) {
    if (
      typeof entry.name === 'string' &&
      typeof entry.network === 'string' &&
      entry.network.startsWith('<Link#')
    ) {
      interfaces.push({
        name: entry.name,
        bytesRecv: Number(entry['received-bytes'] ?? 0),
        bytesSent: Number(entry['sent-bytes'] ?? 0),
      });
    }
  }
  return interfaces;
}

export async function readNetInterfaces(): Promise<NetInterfaceStats[]> {
  const output = await execCommand(['netstat', '-ibn', '--libxo', 'json']);
  return parseNetstatJson(output);
}

export async function readNetDevices(): Promise<string[]> {
  const interfaces = await readNetInterfaces();
  const seen = new Set<string>();
  for (const iface of interfaces) {
    if (!isIgnoredNetInterface(iface.name)) {
      seen.add(iface.name);
    }
  }
  return Array.from(seen);
}

/**
 * Convert a number of bytes to a more logical human-readable string (e.g., 1024 -> 1 K).
 *
 * @param {number} bytes - Number of bytes to convert
 * @param {string} [unit='bytes']  - Either bytes or bits
 * @param {boolean} [imprecise=false] - Reduce precision to 0
 */
export function bytesToHumanString(
  bytes: number,
  unit: string = 'bytes',
  imprecise: boolean = false
): string {
  let quantity = bytes;
  let precision = 1;
  if (imprecise) {
    precision = 0;
  }
  let suffix = 'B';
  if (unit === 'bits') {
    quantity *= 8;
    suffix = 'b';
  }
  if (quantity < 1) {
    return `0 K${suffix}`;
  } else if (quantity < 1000) {
    // Indicate activity, but don't clutter the UI w/ # of bytes
    return `< 1 K${suffix}`;
  } else if (quantity < ONE_MB_IN_B) {
    return `${(quantity / 1000).toFixed(0)} K${suffix}`;
  } else if (quantity < TEN_MB_IN_B) {
    // Show one decimal of precision for < 100 MB
    return `${(quantity / ONE_MB_IN_B).toFixed(precision)} M${suffix}`;
  } else if (quantity < ONE_GB_IN_B) {
    return `${(quantity / ONE_MB_IN_B).toFixed(0)} M${suffix}`;
  } else if (quantity < TEN_GB_IN_B) {
    return `${(quantity / ONE_GB_IN_B).toFixed(precision)} G${suffix}`;
  } else if (quantity < ONE_TB_IN_B) {
    return `${(quantity / ONE_GB_IN_B).toFixed(0)} G${suffix}`;
  } else if (quantity < TEN_TB_IN_B) {
    return `${(quantity / ONE_TB_IN_B).toFixed(precision)} T${suffix}`;
  } else {
    return `${(quantity / ONE_TB_IN_B).toFixed(0)} T${suffix}`;
  }
}

/**
 * Round up to the nearest power of 10 (or half that).
 *
 * @param {number} bytes - Value of bytes to round
 */
export function roundMax(bytes: number) {
  let result = Math.pow(10, Math.ceil(Math.log10(bytes)));
  while (result / 2 > bytes && result > 20000) {
    result /= 2;
  }
  return result;
}

export function getDisplayTypeSetting(settings: Gio.Settings, key: string) {
  let t = DisplayType.Both;
  switch (settings.get_string(key)) {
    case 'chart':
      t = DisplayType.Chart;
      break;
    case 'numeric':
      t = DisplayType.Numeric;
      break;
    case 'both':
      t = DisplayType.Both;
      break;
  }
  return t;
}

export class FSUsage {
  public dev;
  public cap;
  public used;
  public mount;

  constructor(dev = '', cap = 0, used = 0, mount = '') {
    this.dev = dev;
    this.cap = cap;
    this.used = used;
    this.mount = mount;
  }

  public usage() {
    if (this.cap <= 0) {
      return 0;
    }
    return Math.round((this.used / this.cap) * 100);
  }
}

export function parseDfJson(output: string): FSUsage[] {
  const fileSystems = new Map<string, FSUsage>();
  if (!output) {
    return [];
  }
  const parsed = JSON.parse(output) as {
    'storage-system-information'?: {
      filesystem?: Array<{
        name?: string;
        'total-blocks'?: number;
        'used-blocks'?: number;
        'mounted-on'?: string;
      }>;
    };
  };
  const entries = parsed?.['storage-system-information']?.filesystem;
  if (!Array.isArray(entries)) {
    return [];
  }
  for (const entry of entries) {
    const dev = entry.name;
    const mount = entry['mounted-on'];
    if (!dev || !mount) {
      continue;
    }
    const cap = Number(entry['total-blocks'] ?? 0) * 1024;
    const used = Number(entry['used-blocks'] ?? 0) * 1024;
    if (cap <= 0) {
      continue;
    }
    let fileSystem = new FSUsage(dev, cap, used, mount);
    if (fileSystems.has(dev)) {
      const old = fileSystems.get(dev);
      if (old && old.mount.length < mount.length) {
        // Only report one mount per device; use the shortest file path
        fileSystem = old;
      }
    }
    fileSystems.set(dev, fileSystem);
  }
  return Array.from(fileSystems.values());
}

export async function readFileSystems(): Promise<FSUsage[]> {
  try {
    const output = await execCommand([
      'df',
      '-k',
      '-t',
      'nodevfs,fdescfs,procfs,linprocfs,linsysfs,nullfs,tmpfs',
      '--libxo',
      'json',
    ]);
    return parseDfJson(output);
  } catch (e) {
    console.warn('[TopHat] Could not run df: ' + e);
    throw e;
  }
}
