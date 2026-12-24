import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { PageSkeleton } from '../ui/Skeleton.jsx';
import { getProtectedRouteDecision } from '../../utils/protectedRouteDecision.js';

export default function ProtectedRoute({ children }) {
  const { isAuthenticated, status } = useAuth();
  const location = useLocation();
  const decision = getProtectedRouteDecision({ isAuthenticated, status, pathname: location.pathname, search: location.search });
  if (decision.kind === 'loading') return <PageSkeleton />;
  if (decision.kind === 'redirect') return <Navigate to={decision.to} replace state={decision.state} />;
  return children;
}
