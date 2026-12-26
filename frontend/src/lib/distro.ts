/**
 * Distro identity: turn a host's free-form OS string (as reported by the
 * agent's os-release or a provider) into a stable distro id, display name,
 * version, family and brand mark.
 *
 * Order matters: appliance/products built on another distro (Proxmox Backup
 * Server on Debian, TrueNAS on Debian) are matched before their base.
 */
import {
  siAlmalinux,
  siAlpinelinux,
  siApple,
  siArchlinux,
  siCentos,
  siDebian,
  siElementary,
  siEndeavouros,
  siFedora,
  siFreebsd,
  siGentoo,
  siKalilinux,
  siLinux,
  siLinuxmint,
  siManjaro,
  siNixos,
  siOpensuse,
  siOpenwrt,
  siOpnsense,
  siPfsense,
  siPopos,
  siProxmox,
  siRaspberrypi,
  siRedhat,
  siRockylinux,
  siSynology,
  siTalos,
  siTruenas,
  siUbiquiti,
  siUbuntu,
  siUnraid,
  siVoidlinux,
  siZorin,
} from 'simple-icons';

export type DistroFamily = 'debian' | 'redhat' | 'arch' | 'suse' | 'alpine' | 'nix' | 'gentoo' | 'void' | 'bsd' | 'windows' | 'macos' | 'appliance' | 'linux' | 'unknown';

export interface DistroMark {
  /** SVG path for a 24×24 viewBox. */
  path: string;
  /** Brand colour, `#RRGGBB`. */
  hex: string;
}

export interface Distro {
  id: string;
  name: string;
  version: string | null;
  family: DistroFamily;
  mark: DistroMark | null;
}

interface Rule {
  id: string;
  name: string;
  family: DistroFamily;
  match: RegExp;
  icon: { path: string; hex: string } | null;
  /** Override the brand colour (e.g. black marks need a readable tint). */
  hex?: string;
  /** Numbers in the string are a model or base-OS version, not this product's. */
  noVersion?: boolean;
}

/** Neutral 2×2 window glyph; the Windows logo is not redistributable. */
const WINDOWS_GLYPH: DistroMark = {
  path: 'M3 3h8.5v8.5H3zm9.5 0H21v8.5h-8.5zM3 12.5h8.5V21H3zm9.5 0H21V21h-8.5z',
  hex: '#4C9AFF',
};

const RULES: Rule[] = [
  // Appliances and products first
  { id: 'proxmox-backup', name: 'Proxmox Backup Server', family: 'appliance', match: /proxmox\s*backup|\bpbs\b/i, icon: siProxmox, noVersion: true },
  { id: 'proxmox', name: 'Proxmox VE', family: 'appliance', match: /proxmox|\bpve\b/i, icon: siProxmox },
  { id: 'truenas', name: 'TrueNAS', family: 'appliance', match: /truenas|freenas/i, icon: siTruenas },
  { id: 'unraid', name: 'Unraid', family: 'appliance', match: /unraid/i, icon: siUnraid },
  { id: 'synology', name: 'Synology DSM', family: 'appliance', match: /synology|\bdsm\b/i, icon: siSynology },
  { id: 'opnsense', name: 'OPNsense', family: 'appliance', match: /opnsense/i, icon: siOpnsense },
  { id: 'pfsense', name: 'pfSense', family: 'appliance', match: /pfsense/i, icon: siPfsense, hex: '#9AA0AA' },
  { id: 'openwrt', name: 'OpenWrt', family: 'appliance', match: /openwrt/i, icon: siOpenwrt },
  { id: 'unifi', name: 'UniFi', family: 'appliance', match: /ubiquiti|unifi|edgeos/i, icon: siUbiquiti, noVersion: true },
  { id: 'talos', name: 'Talos Linux', family: 'appliance', match: /talos/i, icon: siTalos },
  // Debian family
  { id: 'ubuntu', name: 'Ubuntu', family: 'debian', match: /ubuntu/i, icon: siUbuntu },
  { id: 'popos', name: 'Pop!_OS', family: 'debian', match: /pop!?_?os/i, icon: siPopos },
  { id: 'mint', name: 'Linux Mint', family: 'debian', match: /linux\s*mint/i, icon: siLinuxmint },
  { id: 'elementary', name: 'elementary OS', family: 'debian', match: /elementary/i, icon: siElementary },
  { id: 'zorin', name: 'Zorin OS', family: 'debian', match: /zorin/i, icon: siZorin },
  { id: 'kali', name: 'Kali Linux', family: 'debian', match: /kali/i, icon: siKalilinux },
  { id: 'raspios', name: 'Raspberry Pi OS', family: 'debian', match: /raspbian|raspberry\s*pi\s*os/i, icon: siRaspberrypi },
  { id: 'debian', name: 'Debian', family: 'debian', match: /debian/i, icon: siDebian },
  // Red Hat family
  { id: 'rocky', name: 'Rocky Linux', family: 'redhat', match: /rocky/i, icon: siRockylinux },
  { id: 'alma', name: 'AlmaLinux', family: 'redhat', match: /alma/i, icon: siAlmalinux, hex: '#8FB4FF' },
  { id: 'centos', name: 'CentOS', family: 'redhat', match: /centos/i, icon: siCentos },
  { id: 'fedora', name: 'Fedora', family: 'redhat', match: /fedora/i, icon: siFedora },
  { id: 'rhel', name: 'Red Hat Enterprise Linux', family: 'redhat', match: /red\s*hat|\brhel\b/i, icon: siRedhat },
  // Others
  { id: 'manjaro', name: 'Manjaro', family: 'arch', match: /manjaro/i, icon: siManjaro },
  { id: 'endeavouros', name: 'EndeavourOS', family: 'arch', match: /endeavou?r/i, icon: siEndeavouros },
  { id: 'arch', name: 'Arch Linux', family: 'arch', match: /\barch\b|archlinux/i, icon: siArchlinux },
  { id: 'opensuse', name: 'openSUSE', family: 'suse', match: /suse|sles/i, icon: siOpensuse },
  { id: 'alpine', name: 'Alpine Linux', family: 'alpine', match: /alpine/i, icon: siAlpinelinux, hex: '#5FA8D3' },
  { id: 'nixos', name: 'NixOS', family: 'nix', match: /nixos/i, icon: siNixos },
  { id: 'gentoo', name: 'Gentoo', family: 'gentoo', match: /gentoo/i, icon: siGentoo, hex: '#9D93D8' },
  { id: 'void', name: 'Void Linux', family: 'void', match: /\bvoid\b/i, icon: siVoidlinux },
  { id: 'freebsd', name: 'FreeBSD', family: 'bsd', match: /freebsd/i, icon: siFreebsd },
  { id: 'windows-server', name: 'Windows Server', family: 'windows', match: /windows\s+server/i, icon: null },
  { id: 'windows', name: 'Windows', family: 'windows', match: /windows/i, icon: null },
  { id: 'macos', name: 'macOS', family: 'macos', match: /mac\s?os|darwin|os\s?x/i, icon: siApple, hex: '#C8CCD4' },
  { id: 'linux', name: 'Linux', family: 'linux', match: /linux|gnu/i, icon: siLinux },
];

const VERSION_RE = /\b(\d+(?:\.\d+){0,2})\b/;
const CODENAME_RE = /\(([A-Za-z][A-Za-z ]+)\)/;

/** Version label: "12 (Bookworm)", "24.04 LTS", "rolling", or null. */
function extractVersion(os: string): string | null {
  if (/rolling/i.test(os)) return 'rolling';
  const v = os.match(VERSION_RE)?.[1];
  if (!v) return null;
  const lts = /\bLTS\b/i.test(os) ? ' LTS' : '';
  const codename = os.match(CODENAME_RE)?.[1];
  // Only keep codenames that aren't a product name already shown elsewhere
  const keepCodename = codename && !/proxmox|backup|server|datacenter/i.test(codename);
  return `${v}${lts}${keepCodename ? ` (${codename})` : ''}`;
}

export function detectDistro(os: string | null | undefined): Distro {
  const raw = (os ?? '').trim();
  if (!raw) return { id: 'unknown', name: 'Unknown OS', version: null, family: 'unknown', mark: null };

  const rule = RULES.find((r) => r.match.test(raw));
  if (!rule) return { id: 'unknown', name: raw, version: extractVersion(raw), family: 'unknown', mark: null };

  const mark: DistroMark | null =
    rule.family === 'windows' ? WINDOWS_GLYPH : rule.icon ? { path: rule.icon.path, hex: rule.hex ?? `#${rule.icon.hex}` } : null;

  return { id: rule.id, name: rule.name, version: rule.noVersion ? null : extractVersion(raw), family: rule.family, mark };
}

/** "Debian 12 (Bookworm)" style label from a detected distro. */
export function distroLabel(d: Distro): string {
  return d.version ? `${d.name} ${d.version}` : d.name;
}
