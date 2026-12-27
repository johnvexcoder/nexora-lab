import { useQuery } from '@tanstack/react-query';
import { endpoints } from '@/api/endpoints';
import { NAV_GROUPS, isOffered, type NavGroup } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';

/** What is shared with whoever has no account; null for somebody who is signed in. */
export function useVisitorScopes(): string[] | null {
  const visitor = useAuthStore((s) => s.status === 'anonymous' && !s.expired);
  const { data } = useQuery({ queryKey: ['auth', 'options'], queryFn: endpoints.auth.options, staleTime: 60_000, enabled: visitor });
  return visitor ? (data?.guestScopes ?? []) : null;
}

/** The pages this person can use. Follows signing in and out. */
export function useNavGroups(): NavGroup[] {
  const has = useAuthStore((s) => s.has);
  const scopes = useVisitorScopes();
  useAuthStore((s) => s.permissions);
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => isOffered(i, has, scopes)) })).filter((g) => g.items.length > 0);
}
