import { useQueryClient } from '@tanstack/react-query';
import { authClient } from '@/utils/authClient';

export function useChatActions(daoId: string) {
  const qc = useQueryClient();

  const react = async ({ messageId, emoji }: { messageId: string; emoji: string }) => {
    const data = await authClient.post(`/api/dao/${encodeURIComponent(daoId)}/messages/${encodeURIComponent(messageId)}/reactions`, { emoji });
    // invalidate messages cache
    try { await qc.invalidateQueries({ queryKey: [`/api/dao/${daoId}/messages`] }); } catch {};
    return data;
  };

  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('daoId', daoId);
    const res = await authClient.fetch(`/api/dao/${encodeURIComponent(daoId)}/upload`, { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Upload failed');
    const data = await res.json();
    return data;
  };

  return { react, upload };
}
