import { useLocation, useParams } from 'react-router-dom';
import ContributionsWorkspace from '@/components/dashboard/ContributionsWorkspace';

export default function DaoContributionsPage() {
  const { id: daoId } = useParams<{ id: string }>();
  const location = useLocation();
  const memberView = location.pathname.endsWith('/my-contributions');

  if (!daoId) {
    return <div className="p-4 text-sm text-destructive">Invalid community ID</div>;
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      <ContributionsWorkspace daoId={daoId} memberView={memberView} />
    </div>
  );
}
