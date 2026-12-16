'use client';

import { Clock } from 'lucide-react';
import AuthWrapper from '../components/AuthWrapper';

// Placeholder: the Timesheet feature is built later. This keeps the nav entry and route in place.
export default function TimesheetPage() {
  return (
    <AuthWrapper>
      <div className="min-h-screen bg-gray-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex items-center space-x-2">
            <Clock className="h-8 w-8 text-blue-600" />
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Timesheet</h1>
              <p className="text-sm text-gray-600">Coming soon</p>
            </div>
          </div>
        </div>
      </div>
    </AuthWrapper>
  );
}
