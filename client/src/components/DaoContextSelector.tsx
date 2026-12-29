import { ChevronDown, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDaoContext } from "@/contexts/dao-context";

interface DaoContextSelectorProps {
  compact?: boolean;
}

function getRoleBadgeClass(role?: string): string {
  switch (role) {
    case 'admin':
      return 'bg-red-600 text-white';
    case 'elder':
      return 'bg-purple-600 text-white';
    case 'proposer':
      return 'bg-blue-600 text-white';
    default:
      return 'bg-emerald-600 text-white';
  }
}

/**
 * Sticky DAO selector shown in the global nav.
 * It reads from the shared DAO context so the selected DAO stays consistent
 * across dashboard, settings, and DAO-specific pages.
 */
export function DaoContextSelector({ compact = false }: DaoContextSelectorProps) {
  const navigate = useNavigate();
  const {
    daos,
    selectedDao,
    selectedDaoId,
    membershipState,
    selectionState,
    selectDao,
    refreshDaos,
  } = useDaoContext();
  const [showDropdown, setShowDropdown] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!showDropdown) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowDropdown(false);
        triggerRef.current?.focus();
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [showDropdown]);

  const roleBadgeClass = getRoleBadgeClass(selectedDao?.role);

  const handleSelectDao = (daoId: string) => {
    if (membershipState.status !== 'ready' || !daos.some((dao) => dao.id === daoId)) {
      return;
    }
    selectDao(daoId);
    setShowDropdown(false);
    navigate(`/dao/${daoId}`);
  };

  const handleCreateDao = () => {
    setShowDropdown(false);
    navigate("/create-dao");
  };

  if (membershipState.status === 'loading' || selectionState.status === 'loading') {
    return (
      <div data-dao-selector className="relative">
        <Button
          variant="ghost"
          size="sm"
          disabled
          className={compact ? "text-muted-foreground" : "text-slate-400"}
        >
          Loading DAOs...
        </Button>
      </div>
    );
  }

  if (membershipState.status === 'error') {
    return (
      <div data-dao-selector className="relative">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void refreshDaos()}
          className={compact
            ? "text-destructive hover:text-destructive/80"
            : "text-amber-300 hover:text-amber-200"}
          title={membershipState.error}
        >
          DAO load failed (Retry)
        </Button>
      </div>
    );
  }

  if (daos.length === 0) {
    return (
      <div data-dao-selector className="relative">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate('/daos')}
          className={compact
            ? "text-muted-foreground hover:bg-muted hover:text-foreground"
            : "text-slate-300 hover:text-white"}
        >
          No DAOs
        </Button>
      </div>
    );
  }

  const triggerLabel =
    selectionState.status === 'invalid'
      ? 'Invalid DAO'
      : selectedDao
        ? selectedDao.name
        : 'Select DAO';

  return (
    <div ref={containerRef} data-dao-selector className="relative">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={triggerRef}
            variant="ghost"
            size="sm"
            onClick={() => setShowDropdown(!showDropdown)}
            aria-label={`Switch DAO context, current: ${triggerLabel}`}
            aria-expanded={showDropdown}
            aria-haspopup="menu"
            className={compact
              ? "max-w-[9rem] gap-1 px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
              : "gap-2 text-muted-foreground hover:bg-muted hover:text-foreground"}
          >
            <div className={`flex min-w-0 items-center ${compact ? "gap-1" : "gap-2"}`}>
              {selectedDao ? (
                selectedDao.avatar ? (
                  <img
                    src={selectedDao.avatar}
                    alt={selectedDao.name}
                    className="h-5 w-5 rounded-full"
                  />
                ) : (
                  <div className="h-5 w-5 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center text-xs text-white">
                    {selectedDao.name.substring(0, 1)}
                  </div>
                )
              ) : null}

              <span className={compact
                ? "inline max-w-16 truncate text-xs font-medium xl:max-w-24"
                : "hidden sm:inline text-sm font-medium truncate max-w-[120px]"}
              >
                {triggerLabel}
              </span>

              {selectedDao && (
                <span className={`${roleBadgeClass} text-white text-xs px-2 py-0.5 rounded-full font-medium ${compact ? "hidden 2xl:inline-flex" : ""}`}>
                  {selectedDao.role}
                </span>
              )}

              <ChevronDown
                className="h-4 w-4 transition-transform"
                style={{
                  transform: showDropdown ? "rotate(180deg)" : "rotate(0deg)",
                }}
              />
            </div>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs">
          Switch DAO context
        </TooltipContent>
      </Tooltip>

      {showDropdown && (
        <div
          role="menu"
          aria-label="Community selector"
          className="absolute left-0 md:left-auto md:right-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-lg border border-border bg-popover text-popover-foreground shadow-xl z-50 max-h-96 overflow-y-auto"
        >
          <div className="sticky top-0 border-b border-border bg-popover px-4 py-3">
            <h3 className="text-sm font-bold text-foreground">My DAOs</h3>
            <p className="text-xs mt-0.5 text-muted-foreground">
              {daos.length === 1 ? '1 community' : `${daos.length} communities`}
            </p>
          </div>

          <div className="divide-y divide-border">
            {daos.map((dao) => (
              <button
                key={dao.id}
                type="button"
                role="menuitem"
                onClick={() => handleSelectDao(dao.id)}
                className={`w-full text-left px-4 py-3 transition-colors hover:bg-muted ${
                  selectedDaoId === dao.id ? "bg-muted" : ""
                }`}
              >
                <div className="flex items-center gap-3">
                  {dao.avatar ? (
                    <img
                      src={dao.avatar}
                      alt={dao.name}
                      className="h-8 w-8 rounded-full"
                    />
                  ) : (
                    <div className="h-8 w-8 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center text-xs text-white font-bold shrink-0">
                      {dao.name.substring(0, 1)}
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <p className="text-sm font-medium truncate text-foreground">
                        {dao.name}
                      </p>
                      {selectedDaoId === dao.id && (
                        <span className="text-xs font-bold text-primary shrink-0">Selected</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <span className={`${getRoleBadgeClass(dao.role)} text-xs px-1.5 py-0.5 rounded`}>
                        {dao.role}
                      </span>
                      {dao.treasuryUSD !== undefined && (
                        <span className="text-xs text-muted-foreground">
                          ${dao.treasuryUSD.toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={handleCreateDao}
            className="w-full text-left px-4 py-3 transition-colors text-sm font-medium border-t border-border bg-muted/50 hover:bg-muted text-primary flex items-center gap-2"
          >
            <Plus className="h-4 w-4" />
            Create New DAO
          </button>
        </div>
      )}
    </div>
  );
}

export default DaoContextSelector;
