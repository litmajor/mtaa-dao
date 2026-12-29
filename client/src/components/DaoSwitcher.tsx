import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, ChevronDown, TrendingUp, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useDaoContext } from '@/contexts/dao-context';

export default function DaoSwitcher() {
  const navigate = useNavigate();
  const { id: routeDaoId } = useParams();
  const {
    daos,
    selectedDaoId,
    membershipState,
    selectionState,
    selectDao,
    refreshDaos,
  } = useDaoContext();
  const [open, setOpen] = useState(false);

  const validatedRouteDao = useMemo(
    () => (routeDaoId && membershipState.status === 'ready' ? daos.find((dao) => dao.id === routeDaoId) ?? null : null),
    [daos, membershipState.status, routeDaoId]
  );
  const isRouteDaoInvalid =
    Boolean(routeDaoId) && membershipState.status === 'ready' && !validatedRouteDao;

  const activeDaoId = validatedRouteDao?.id ?? selectedDaoId ?? null;
  const currentDao = useMemo(
    () => (activeDaoId ? daos.find((dao) => dao.id === activeDaoId) ?? null : null),
    [activeDaoId, daos]
  );

  const switchDao = (daoId: string) => {
    if (membershipState.status !== 'ready' || !daos.some((dao) => dao.id === daoId)) {
      return;
    }
    selectDao(daoId);
    navigate(`/dao/${daoId}`);
    setOpen(false);
  };

  const triggerTitle =
    membershipState.status === 'loading'
      ? 'Loading groups...'
      : membershipState.status === 'error'
        ? 'Failed to load groups'
        : isRouteDaoInvalid || selectionState.status === 'invalid'
          ? 'Inaccessible group'
          : currentDao?.name || 'Select a group';

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="outline" className="w-full justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-gradient-to-r from-purple-500 to-pink-500 flex items-center justify-center text-white font-bold">
              {currentDao?.name?.[0] || 'M'}
            </div>
            <div className="text-left">
              <p className="font-semibold text-sm">{triggerTitle}</p>
              <p className="text-xs text-gray-500">
                {membershipState.status === 'error' ? 'Retry needed' : `${daos.length} groups`}
              </p>
            </div>
          </div>
          <ChevronDown className="w-4 h-4" />
        </Button>
      </SheetTrigger>

      <SheetContent side="left" className="w-80">
        <SheetHeader>
          <SheetTitle>My Groups</SheetTitle>
        </SheetHeader>

        <div className="mt-6 space-y-2">
          {membershipState.status === 'loading' ? (
            <div className="text-center py-8 text-gray-500">Loading groups...</div>
          ) : membershipState.status === 'error' ? (
            <div className="text-center py-8 text-red-500 space-y-3">
              <p className="text-sm">{membershipState.error}</p>
              <Button onClick={() => void refreshDaos()} size="sm" variant="outline">
                Retry
              </Button>
            </div>
          ) : daos.length === 0 ? (
            <div className="text-center py-8 text-gray-500">
              <Users className="w-12 h-12 mx-auto mb-2 opacity-50" />
              <p className="text-sm">No groups yet</p>
              <Button
                onClick={() => navigate('/daos')}
                size="sm"
                className="mt-4"
              >
                Discover Groups
              </Button>
            </div>
          ) : (
            daos.map((dao) => (
              <button
                key={dao.id}
                onClick={() => switchDao(dao.id)}
                className={`w-full p-3 rounded-lg flex items-start gap-3 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors ${
                  dao.id === activeDaoId ? 'bg-purple-50 dark:bg-purple-900/20 border-2 border-purple-500' : 'border border-gray-200 dark:border-gray-700'
                }`}
              >
                <div className={`w-10 h-10 rounded-full flex items-center justify-center text-white font-bold flex-shrink-0 ${
                  dao.gradient ? `bg-gradient-to-r ${dao.gradient}` : 'bg-gradient-to-r from-purple-500 to-pink-500'
                }`}>
                  {dao.avatar || dao.name[0]}
                </div>

                <div className="flex-1 text-left">
                  <div className="flex items-center justify-between mb-1">
                    <p className="font-semibold text-sm">{dao.name}</p>
                    {dao.id === activeDaoId && (
                      <Check className="w-4 h-4 text-purple-600" />
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
                    <span className="flex items-center gap-1">
                      <Users className="w-3 h-3" />
                      {dao.memberCount ?? 0}
                    </span>
                    <span className="flex items-center gap-1">
                      <TrendingUp className="w-3 h-3" />
                      ${Number(dao.treasuryBalance ?? 0).toLocaleString()}
                    </span>
                  </div>

                  {dao.recentActivity && (
                    <p className="text-xs text-gray-500 mt-1 truncate">
                      {dao.recentActivity}
                    </p>
                  )}
                </div>

                {dao.role === 'elder' && (
                  <Badge variant="outline" className="text-xs">Elder</Badge>
                )}
              </button>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
