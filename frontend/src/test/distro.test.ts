import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectDistro, distroLabel } from '@/lib/distro';

describe('detectDistro', () => {
  const cases: Array<[string, string, string | null]> = [
    ['Debian 12 (Bookworm)', 'debian', '12 (Bookworm)'],
    ['Ubuntu 24.04 LTS', 'ubuntu', '24.04 LTS'],
    ['Fedora Server 40', 'fedora', '40'],
    ['Proxmox VE 8.2', 'proxmox', '8.2'],
    ['Debian 12 (Proxmox Backup Server)', 'proxmox-backup', null],
    ['TrueNAS SCALE 24.04', 'truenas', '24.04'],
    ['OPNsense 24.7', 'opnsense', '24.7'],
    ['Ubiquiti UniFi USW-Pro-24', 'unifi', null],
    ['Windows Server 2022 Datacenter', 'windows-server', '2022'],
    ['Windows 11 Pro', 'windows', '11'],
    ['Alpine Linux 3.20', 'alpine', '3.20'],
    ['Arch Linux (rolling)', 'arch', 'rolling'],
    ['Rocky Linux 9.4', 'rocky', '9.4'],
    ['openSUSE Tumbleweed', 'opensuse', null],
    ['NixOS 24.05 (Uakari)', 'nixos', '24.05 (Uakari)'],
    ['Raspbian GNU/Linux 12 (bookworm)', 'raspios', '12 (bookworm)'],
    ['FreeBSD 14.1-RELEASE', 'freebsd', '14.1'],
    ['Some Linux 5', 'linux', '5'],
  ];

  for (const [os, id, version] of cases) {
    it(`detects ${os}`, () => {
      const d = detectDistro(os);
      assert.equal(d.id, id);
      assert.equal(d.version, version);
    });
  }

  it('never mistakes "search" or "starch" for Arch', () => {
    assert.notEqual(detectDistro('Research Appliance 2').id, 'arch');
    assert.notEqual(detectDistro('Starch OS').id, 'arch');
  });

  it('handles missing and unknown OS strings', () => {
    assert.equal(detectDistro('').id, 'unknown');
    assert.equal(detectDistro(undefined).id, 'unknown');
    const unknown = detectDistro('Plan 9 4');
    assert.equal(unknown.id, 'unknown');
    assert.equal(unknown.mark, null);
  });

  it('provides a brand mark for known distros, including a neutral Windows glyph', () => {
    assert.ok(detectDistro('Debian 12').mark?.path.length);
    assert.match(detectDistro('Windows 11').mark?.hex ?? '', /^#/);
  });

  it('formats labels with versions', () => {
    assert.equal(distroLabel(detectDistro('Ubuntu 24.04 LTS')), 'Ubuntu 24.04 LTS');
    assert.equal(distroLabel(detectDistro('Arch Linux')), 'Arch Linux');
  });
});
