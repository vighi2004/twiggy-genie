import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AppLayout from './layouts/AppLayout.jsx';
import ProtectedRoute from './components/routing/ProtectedRoute.jsx';
import { PageSkeleton } from './components/ui/Skeleton.jsx';

const HomePage = lazy(() => import('./pages/HomePage.jsx'));
const LoginPage = lazy(() => import('./pages/AuthPage.jsx').then((module) => ({ default: module.LoginPage })));
const SignupPage = lazy(() => import('./pages/AuthPage.jsx').then((module) => ({ default: module.SignupPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage.jsx'));
const RestaurantDiscoveryPage = lazy(() => import('./pages/RestaurantDiscoveryPage.jsx'));
const RestaurantMenuPage = lazy(() => import('./pages/RestaurantMenuPage.jsx'));
const CartPage = lazy(() => import('./pages/CartPage.jsx'));
const GeniePage = lazy(() => import('./pages/GeniePage.jsx'));
const OrdersPage = lazy(() => import('./pages/OrdersPage.jsx'));
const GroupOrderPage = lazy(() => import('./pages/GroupOrderPage.jsx'));
const GroupInvitePage = lazy(() => import('./pages/GroupOrderPage.jsx').then((module) => ({ default: module.GroupInvitePage })));
const MyGroupsPage = lazy(() => import('./pages/MyGroupsPage.jsx'));

export default function App() {
  return (
    <Suspense fallback={<PageSkeleton />}><Routes>
      <Route element={<AppLayout />}>
        <Route index element={<HomePage />} />
        <Route path="restaurants" element={<ProtectedRoute><RestaurantDiscoveryPage /></ProtectedRoute>} />
        <Route path="restaurants/:restaurantId" element={<ProtectedRoute><RestaurantMenuPage /></ProtectedRoute>} />
        <Route path="login" element={<LoginPage />} />
        <Route path="signup" element={<SignupPage />} />
        <Route path="genie" element={<ProtectedRoute><GeniePage /></ProtectedRoute>} />
        <Route path="cart" element={<ProtectedRoute><CartPage /></ProtectedRoute>} />
        <Route path="orders" element={<ProtectedRoute><OrdersPage /></ProtectedRoute>} />
        <Route path="orders/:orderId" element={<ProtectedRoute><OrdersPage /></ProtectedRoute>} />
        <Route path="groups" element={<ProtectedRoute><MyGroupsPage /></ProtectedRoute>} />
        <Route path="groups/join/:inviteCode" element={<ProtectedRoute><GroupInvitePage /></ProtectedRoute>} />
        <Route path="groups/:groupId" element={<ProtectedRoute><GroupOrderPage /></ProtectedRoute>} />
        <Route path="profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes></Suspense>
  );
}
