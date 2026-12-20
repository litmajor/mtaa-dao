
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent } from './ui/card';
import { Badge } from './ui/badge';
import { Award, TrendingUp, Users } from 'lucide-react';
import { authClient } from '@/utils/authClient';

interface FeaturedDao {
  name: string;
  description?: string | null;
  memberCount: number;
  activeProposals: number;
}

export default function DaoOfTheWeekBanner() {
  const { data: dao, isError, isLoading } = useQuery<FeaturedDao>({
    queryKey: ['/api/v1/daos/featured'],
    queryFn: () => authClient.get<FeaturedDao>('/api/v1/daos/featured'),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  if (isError) {
    return <p className="text-center text-sm text-slate-400" role="status">The public community snapshot is unavailable right now.</p>;
  }

  if (isLoading) {
    return <p className="text-center text-sm text-slate-400" role="status">Loading public community snapshot...</p>;
  }

  if (!dao) {
    return <p className="text-center text-sm text-slate-400" role="status">No featured community is available yet.</p>;
  }

  return (
    <Card className="bg-gradient-to-r from-orange-500/15 via-amber-500/10 to-slate-900 border border-orange-500/35 mb-8 text-left shadow-lg">
      <CardContent className="p-6">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div className="flex items-center gap-4">
            <div className="bg-[#FF7F3F] rounded-full p-3 flex-shrink-0">
              <Award className="w-7 h-7 text-slate-950" />
            </div>
            <div>
              <Badge className="bg-[#FF7F3F] text-slate-950 font-semibold mb-2">
                DAO OF THE WEEK
              </Badge>
              <h3 className="text-2xl font-bold text-white">{dao.name}</h3>
              <p className="text-slate-300 text-sm">{dao.description}</p>
            </div>
          </div>
          <div className="flex gap-6">
            <div className="text-center">
              <div className="flex items-center gap-1 text-white">
                <Users className="w-4 h-4 text-orange-400" />
                <span className="font-bold tabular-nums">{dao.memberCount}</span>
              </div>
              <p className="text-xs text-slate-400">Members</p>
            </div>
            <div className="text-center">
              <div className="flex items-center gap-1 text-white">
                <TrendingUp className="w-4 h-4 text-emerald-400" />
                <span className="font-bold tabular-nums">{dao.activeProposals}</span>
              </div>
              <p className="text-xs text-slate-400">Proposals</p>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
