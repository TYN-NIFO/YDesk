'use client';

import { rolesOf, roleWord } from '@/lib/roles';
import { PageHeading } from './ui/WorkspaceUI';

import { useState } from 'react';
import { useSelector } from 'react-redux';
import { useRouter } from 'next/navigation';
import { RootState } from '@/lib/store';
import { useGetUsersQuery, useLogoutMutation } from '@/lib/api';
import { useDispatch } from 'react-redux';
import { logout } from '@/lib/slices/authSlice';
import authService from '@/lib/authService';
import toast from 'react-hot-toast';
import {
  Shield,
  Settings,
  Users,
  FolderOpen,
  Calendar,
  Plane
} from 'lucide-react';
import PolicyManager from './PolicyManager';
import LeaveAnalyticsDashboard from './LeaveAnalyticsDashboard';
import CategoryManager from './CategoryManager';
import TravelGuidelines from './TravelGuidelines';


export default function AdminDashboard() {
  const [activeTab, setActiveTab] = useState('overview');
  const { user } = useSelector((state: RootState) => state.auth);
  const { data: users, isLoading: usersLoading } = useGetUsersQuery({});
  const [logoutMutation] = useLogoutMutation();
  const router = useRouter();
  const dispatch = useDispatch();

  // Handle logout
  const handleLogout = async () => {
    try {
      await logoutMutation(undefined).unwrap();
      await authService.logout();
      dispatch(logout());
      router.push('/login');
    } catch (error) {
      console.error('Logout error:', error);
      toast.error('Logout failed, redirecting to login...');
      // Force logout even if API call fails
      await authService.logout();
      dispatch(logout());
      router.push('/login');
    }
  };

  const tabs = [
    { id: 'overview', label: 'Leave & WFH', icon: Calendar },
    { id: 'users', label: 'Users', icon: Users },
    { id: 'policy', label: 'Policy', icon: Settings },
    { id: 'categories', label: 'Categories', icon: FolderOpen },
    { id: 'travel-guidelines', label: 'Travel Guidelines', icon: Plane }
  ];

  const renderTabContent = () => {
    switch (activeTab) {
      case 'overview':
        // The home screen: who is away or working from home, as boxes, by person and on the calendar.
        return <LeaveAnalyticsDashboard userRole="admin" userEmail={user?.email || ''} calendarOnly />;

      case 'users':
        return (
          <div className="ui-panel bg-white rounded-lg shadow">
            <div className="px-6 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-medium text-gray-900">Users Management</h2>
                <p className="text-sm text-gray-600">Manage system users and their roles</p>
              </div>
              <button
                onClick={() => router.push('/admin/users')}
                className="ui-button ui-button-primary bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 text-sm font-medium"
              >
                Open Full Management
              </button>
            </div>

            <div className="p-6">
              {usersLoading ? (
                <div className="flex items-center justify-center py-8">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                  <span className="ml-2">Loading users...</span>
                </div>
              ) : users && users.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200">
                    <thead className="ui-table-head bg-gray-50">
                      <tr>
                        <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Name
                        </th>
                        <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Email
                        </th>
                        <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Role
                        </th>
                        <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {users.map((user: any) => (
                        <tr key={user._id} className="hover:bg-gray-50">
                          <td data-label="Name" className="ui-table-td px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                            {user.name}
                          </td>
                          <td data-label="Email" className="ui-table-td px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                            {user.email}
                          </td>
                          <td data-label="Role" className="ui-table-td px-6 py-4 whitespace-nowrap">
                            <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-800">{(rolesOf(user).length ? rolesOf(user) : [undefined]).map(roleWord).join(' · ')}</span>
                          </td>
                          <td data-label="Status" className="ui-table-td px-6 py-4 whitespace-nowrap">
                            <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${user.isActive ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                              }`}>
                              {user.isActive ? 'ACTIVE' : 'INACTIVE'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-4 text-center">
                    <button
                      onClick={() => router.push('/admin/users')}
                      className="min-h-[44px] text-blue-600 hover:text-blue-800 text-sm font-medium"
                    >
                      View all users & manage →
                    </button>
                  </div>
                </div>
              ) : (
                <div className="text-center py-8">
                  <Users className="h-12 w-12 text-gray-400 mx-auto mb-4" />
                  <p className="text-gray-500">No users found</p>
                </div>
              )}
            </div>
          </div>
        );

      case 'policy':
        return <PolicyManager />;

      case 'categories':
        return <CategoryManager />;

      case 'travel-guidelines':
        return <TravelGuidelines />;

      default:
        return null;
      }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="ui-page !pb-0"><PageHeading title="Administration" description="Who is on leave or working from home, and the expense policy settings." icon={Shield} /></div>

      {/* Main Content */}
      <div className="ui-page !pt-0">
        {/* Tabs */}
        <div className="border-b border-gray-200 mb-6">
          <nav className="ui-tabs -mb-px flex flex-wrap md:flex-nowrap gap-6 md:overflow-x-auto whitespace-nowrap" aria-label="Administration sections">
            {tabs.map((tab: any) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                  className={`ui-tab ${`flex items-center py-2 px-1 border-b-2 font-medium text-sm ${activeTab === tab.id
                    ? 'border-blue-500 text-blue-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                    }`}`}
                >
                  <Icon className="h-5 w-5 mr-2" />
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Tab Content */}
        {renderTabContent()}
      </div>
    </div>
  );
}
