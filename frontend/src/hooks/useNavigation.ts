import { NAV_GROUPS, type NavGroup } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';

/** The pages this person can use. Follows signing in and out. */
export function useNavGroups(): NavGroup[] {
  const has = useAuthStore((s) => s.has);
  useAuthStore((s) => s.permissions);
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.permission || has(i.permission)) })).filter((g) => g.items.length > 0);
}
