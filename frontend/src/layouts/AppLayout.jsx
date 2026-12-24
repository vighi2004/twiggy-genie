import { Outlet } from 'react-router-dom';
import AppShell from '../components/navigation/AppShell.jsx';

export default function AppLayout() {
  return <AppShell><Outlet /></AppShell>;
}
