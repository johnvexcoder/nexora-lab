export interface Preset {
  id: string;
  label: string;
  /** On the button. */
  name: string;
  /** What an issuer looks like there. */
  example: string;
  /** Where everybody has the same. */
  issuer?: string;
  scopes: string;
  /** Whether it tells the groups of somebody. */
  groups: boolean;
  /** What its documentation says one has to know. */
  note: string;
}

export const PRESETS: Preset[] = [
  { id: 'authentik', label: 'authentik', name: 'authentik', example: 'https://auth.example.com/application/o/nexora/', scopes: 'openid profile email', groups: true, note: 'Choose a signing key in the provider there, or Nexora can not check its answers.' },
  { id: 'authelia', label: 'Authelia', name: 'Authelia', example: 'https://auth.example.com', scopes: 'openid profile email groups', groups: true, note: 'The issuer is the address of Authelia itself.' },
  { id: 'keycloak', label: 'Keycloak', name: 'Keycloak', example: 'https://auth.example.com/realms/home', scopes: 'openid profile email', groups: true, note: 'For rules with groups, add a Group Membership mapper there with the claim name groups. With full group paths on, a group is written like /family.' },
  { id: 'google', label: 'Google', name: 'Google', example: 'https://accounts.google.com', issuer: 'https://accounts.google.com', scopes: 'openid profile email', groups: false, note: 'Google tells no groups, so use rules with addresses. It needs an https address for Nexora.' },
  { id: 'other', label: 'Another one', name: 'Single sign-on', example: 'https://auth.example.com', scopes: 'openid profile email', groups: true, note: 'Anything that speaks OpenID Connect and signs with a key pair (RS256, ES256 and others).' },
];

/** Which one this is, by its address and otherwise by its name. */
export function presetOf(issuer: string, name: string): Preset {
  const byAddress = /^https:\/\/accounts\.google\.com\/?$/.test(issuer) ? 'google' : /\/application\/o\/[^/]+\/?$/.test(issuer) ? 'authentik' : /\/realms\/[^/]+\/?$/.test(issuer) ? 'keycloak' : null;
  return PRESETS.find((p) => p.id === byAddress) ?? PRESETS.find((p) => p.id !== 'google' && p.name.toLowerCase() === name.trim().toLowerCase()) ?? PRESETS.at(-1)!;
}
