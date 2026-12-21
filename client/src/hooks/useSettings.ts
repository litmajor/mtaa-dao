import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authClient } from '@/utils/authClient';

export interface UserSettingsData {
  theme: 'light' | 'dark' | 'system';
  fontSize: 'small' | 'normal' | 'large' | 'xlarge';
  language: string;
  timezone: string;
  preferredCurrency: string;
  profileVisibility: 'public' | 'friends' | 'private';
  activityVisibility: 'public' | 'members' | 'private';
  emailNotifications: boolean;
  pushNotifications: boolean;
  smsNotifications: boolean;
  twoFactorEnabled: boolean;
  twoFactorMethod: 'authenticator' | 'sms' | 'email';
  sessionTimeout: number;
  highContrast: boolean;
  reducedMotion: boolean;
  notifyGovernance?: boolean;
  notifyTreasury?: boolean;
  notifyMorio?: boolean;
  notifyWeeklySummary?: boolean;
}

async function fetchSettings(): Promise<UserSettingsData> {
  const json = await authClient.get<any>('/api/settings/all');
  return json.settings || json.data || json;
}

async function updateSettingsFn(patch: Partial<UserSettingsData>): Promise<void> {
  await authClient.put('/api/settings/update', patch);
}

export function useSettings() {
  const qc = useQueryClient();

  const query = useQuery<UserSettingsData>({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 30_000,
  });

  const mutation = useMutation({
    mutationFn: updateSettingsFn,
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: ['settings'] });
      const prev = qc.getQueryData<UserSettingsData>(['settings']);
      qc.setQueryData(['settings'], (old: any) => ({ ...old, ...patch }));
      return { prev };
    },
    onError: (_err, _vars, ctx: any) => {
      if (ctx?.prev) qc.setQueryData(['settings'], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });

  function update(patch: Partial<UserSettingsData>) {
    // Optimistic localStorage update for theme
    if (patch.theme) {
      localStorage.setItem('mtaa_theme', patch.theme);
      document.documentElement.classList.remove('light', 'dark');
      if (patch.theme !== 'system') document.documentElement.classList.add(patch.theme);
    }
    if (patch.language) localStorage.setItem('mtaa_lang', patch.language);
    mutation.mutate(patch);
  }

  return {
    settings: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    isSaving: mutation.isPending,
    update,
  };
}
