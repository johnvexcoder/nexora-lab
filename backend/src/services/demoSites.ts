import { createSite, listSites } from '../sites/store';

/** Two places for the demo, as long as there are none. */
export function seedDemoSites(): void {
  if (listSites().length > 0) return;
  createSite({ name: 'Home', note: 'Rack in the hallway', hosts: ['pve0', 'pve1', 'gateway', 'switch01'] });
  createSite({ name: 'Garage', note: 'Storage and backups, away from the rack', hosts: ['pve2'] });
}
