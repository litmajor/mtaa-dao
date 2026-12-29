import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authClient } from '@/utils/authClient';

export function useMessages(daoId: string) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: [`/api/dao/${daoId}/messages`],
    enabled: Boolean(daoId),
    queryFn: async () => {
      const data = await authClient.get<{ messages?: any[] }>(`/api/dao/${encodeURIComponent(daoId)}/messages?limit=200`);
      return data?.messages || [];
    },
    refetchInterval: 5000
  });

  const create = async (payload: any) => {
    const data = await authClient.post(`/api/dao/${encodeURIComponent(daoId)}/messages`, payload);
    try { await queryClient.invalidateQueries({ queryKey: [`/api/dao/${daoId}/messages`] }); } catch {}
    return data;
  };

  const update = async ({ messageId, content }: { messageId: string; content: string }) => {
    const data = await authClient.patch(`/api/dao/${encodeURIComponent(daoId)}/messages/${encodeURIComponent(messageId)}`, { content });
    try { await queryClient.invalidateQueries({ queryKey: [`/api/dao/${daoId}/messages`] }); } catch {}
    return data;
  };

  const remove = async (messageId: string) => {
    await authClient.delete(`/api/dao/${encodeURIComponent(daoId)}/messages/${encodeURIComponent(messageId)}`);
    try { await queryClient.invalidateQueries({ queryKey: [`/api/dao/${daoId}/messages`] }); } catch {}
  };

  return {
    messages: query.data || [],
    isLoading: query.isLoading,
    error: query.error,
    create,
    update,
    remove
  };
}
